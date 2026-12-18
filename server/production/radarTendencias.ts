/**
 * Radar de tendências (parte que fala com banco, redes e IA).
 *
 * Uma vez por dia (a partir das 7h de Brasília, pelo worker de 5 minutos):
 * 1. Junta sinais públicos e oficiais:
 *    - Google Trends Brasil (RSS oficial de tendências do dia);
 *    - Search Console do Portal (buscas que cresceram nos últimos 7 dias);
 *    - YouTube (vídeos da última semana sobre a palavra-chave de cada projeto, com a conta conectada).
 * 2. A IA escolhe, por projeto, só o que tem ligação real (máx. 3), sempre apontando o sinal de origem.
 *    Com o Botão Mestre desligado não chama IA: usa casamento por palavra-chave (sem Google Trends).
 * 3. Grava em `trendRadar/atual` (+ histórico do dia) e os geradores de post usam sozinhos.
 */
import { COLLECTIONS, firestore, nowIso } from './store.js';
import { listAllPortalProjectsFromDb } from './almaPortfolio.js';
import { ensureValidSocialAccessToken } from './social.js';
import { isGlobalAutomationEnabled } from './automationGate.js';
import { querySearchAnalytics } from './googleSearchConsole.js';
import { sanitizeSecretText } from './aiErrorDiagnostic.js';
import {
  type Oportunidade, type ProjetoRadar, type Sinal,
  blocoPromptRadar, buscasEmAlta, casarPorPalavraChave, dataBrasilia, horaBrasiliaRadar, lerBuscaYoutube,
  lerTrendsRss, promptRadar, temaDoAutopilot, validarRespostaIA, extrairListaIA
} from './radarCore.js';

export const DOC_RADAR_ATUAL = 'atual';
export const DOC_STATUS_RADAR = 'trend_radar_status';
export const HORA_INICIO_RADAR = 7;
export const VALIDADE_RADAR_MS = 48 * 60 * 60 * 1000;
const TIMEOUT_FONTE_MS = 12_000;
const MAX_PROJETOS_YOUTUBE = 8;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (input, init) => fetch(input, init);
type AiLike = (prompt: string, timeoutMs: number) => Promise<string>;
let aiImpl: AiLike | null = null;
type ConsoleLike = typeof querySearchAnalytics;
let consoleImpl: ConsoleLike = querySearchAnalytics;

export function setRadarDepsForTesting(deps: { fetch?: FetchLike | null; ai?: AiLike | null; searchConsole?: ConsoleLike | null }): void {
  if ('fetch' in deps) fetchImpl = deps.fetch || ((input, init) => fetch(input, init));
  if ('ai' in deps) aiImpl = deps.ai || null;
  if ('searchConsole' in deps) consoleImpl = deps.searchConsole || querySearchAnalytics;
}

async function chamarIA(prompt: string, timeoutMs: number): Promise<string> {
  if (aiImpl) return aiImpl(prompt, timeoutMs);
  // Import dinâmico: evita ciclo de importação com o motor de marketing, que também lê o radar.
  const { executeAiWith2SecAntiFall } = await import('./antiFallEngine.js');
  const r = await executeAiWith2SecAntiFall({
    prompt,
    systemInstruction: 'Você é um analista de tendências rigoroso. Só aponta oportunidades com ligação real e nunca usa tragédias como gancho.',
    jsonOutput: true,
    // Lista de até 25 itens com 3 frases curtas cada: 3000 tokens cortava a resposta no meio.
    maxTokens: 8192,
    timeoutMs
  });
  return r.text;
}

async function comTempo<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: any;
  const t = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  try { return await Promise.race([p, t]); } finally { clearTimeout(timer); }
}

async function sinaisTrends(avisos: string[]): Promise<Sinal[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_FONTE_MS);
    try {
      const res = await fetchImpl('https://trends.google.com/trending/rss?geo=BR', { signal: controller.signal, headers: { 'User-Agent': 'PortalVipBrasil-Radar/1.0' } });
      if (!res.ok) { avisos.push(`Google Trends respondeu HTTP ${res.status}.`); return []; }
      return lerTrendsRss(await res.text());
    } finally { clearTimeout(timer); }
  } catch (error) {
    avisos.push(`Google Trends indisponível agora: ${sanitizeSecretText(error).slice(0, 120)}`);
    return [];
  }
}

const isoDia = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function sinaisSearchConsole(nowMs: number, avisos: string[]): Promise<Sinal[]> {
  try {
    // O Search Console tem ~2 dias de atraso: janelas de 7 dias terminando anteontem.
    const fim = nowMs - 2 * 86_400_000;
    const [atual, anterior] = await Promise.all([
      consoleImpl({ startDate: isoDia(fim - 6 * 86_400_000), endDate: isoDia(fim), dimensions: ['query'], rowLimit: 250 }),
      consoleImpl({ startDate: isoDia(fim - 13 * 86_400_000), endDate: isoDia(fim - 7 * 86_400_000), dimensions: ['query'], rowLimit: 250 })
    ]);
    if (!atual.configured) {
      avisos.push(`Search Console: ${sanitizeSecretText(atual.error || 'não configurado').slice(0, 220)} O radar não vê as buscas que chegam ao Portal.`);
      return [];
    }
    if (atual.error) { avisos.push(`Search Console: ${sanitizeSecretText(atual.error).slice(0, 160)}`); return []; }
    return buscasEmAlta(atual.rows, anterior.rows || []);
  } catch (error) {
    avisos.push(`Search Console indisponível agora: ${sanitizeSecretText(error).slice(0, 120)}`);
    return [];
  }
}

async function tokenYoutube(): Promise<{ token: string; canaisProprios: string[] } | null> {
  const snap = await firestore().collection(COLLECTIONS.socialConnections).where('provider', '==', 'youtube').limit(5).get();
  // Os canais do próprio Portal não contam como "em alta lá fora".
  const canaisProprios = snap.docs.map((d: any) => String(d.data()?.accountId || '')).filter(Boolean);
  for (const doc of snap.docs) {
    const d = doc.data() || {};
    if (d.status && d.status !== 'connected') continue;
    try { return { token: await ensureValidSocialAccessToken(doc.id), canaisProprios }; } catch { /* tenta a próxima */ }
  }
  return null;
}

async function sinaisYoutube(projetos: ProjetoRadar[], nowMs: number, avisos: string[]): Promise<Sinal[]> {
  let acesso: { token: string; canaisProprios: string[] } | null = null;
  try { acesso = await tokenYoutube(); } catch { acesso = null; }
  const token = acesso?.token || null;
  if (!token) { avisos.push('YouTube não conectado: o radar não vê os vídeos recentes do nicho.'); return []; }
  const desde = new Date(nowMs - 7 * 86_400_000).toISOString();
  const out: Sinal[] = [];
  let pedirReconexao = false;
  await Promise.all(projetos.slice(0, MAX_PROJETOS_YOUTUBE).map(async (p, idx) => {
    const termo = (p.keywords || [])[0] || p.segment || p.name;
    const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=5&order=viewCount&regionCode=BR&relevanceLanguage=pt&publishedAfter=${encodeURIComponent(desde)}&q=${encodeURIComponent(termo)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_FONTE_MS);
    try {
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
      if (res.status === 401 || res.status === 403) { pedirReconexao = true; return; }
      if (!res.ok) return;
      out.push(...lerBuscaYoutube(await res.json(), p.id, `yt${idx + 1}_`, acesso?.canaisProprios || []));
    } catch { /* uma busca falhar não derruba o radar */ } finally { clearTimeout(timer); }
  }));
  if (pedirReconexao) avisos.push('Reconecte o YouTube uma vez no Portal (Redes Sociais) para o radar buscar vídeos recentes.');
  return out;
}

function respostaTemLista(texto: string): boolean {
  return extrairListaIA(texto) !== null;
}

export interface ResumoRadar {
  ran: boolean;
  reason?: string;
  data?: string;
  metodo?: 'ia' | 'palavra_chave';
  sinais?: number;
  oportunidades?: number;
  avisos?: string[];
}

export async function atualizarRadar(options: { budgetMs: number; nowMs?: number; force?: boolean }): Promise<ResumoRadar> {
  const nowMs = options.nowMs ?? Date.now();
  const startedAt = Date.now();
  const db = firestore();
  const hoje = dataBrasilia(nowMs);
  const statusRef = db.collection(COLLECTIONS.systemSettings).doc(DOC_STATUS_RADAR);

  if (!options.force) {
    if (horaBrasiliaRadar(nowMs) < HORA_INICIO_RADAR) return { ran: false, reason: 'antes_das_7h' };
    const st = await statusRef.get().catch(() => null);
    const d = st?.exists ? st.data() : null;
    if (d?.date === hoje) return { ran: false, reason: 'ja_rodou_hoje' };
    // Tentativa recente que não terminou: espera 30 min antes de tentar de novo.
    const tentou = Date.parse(String(d?.startedAt || ''));
    if (Number.isFinite(tentou) && nowMs - tentou < 30 * 60 * 1000) return { ran: false, reason: 'tentativa_recente' };
  }
  if (options.budgetMs < 40_000) return { ran: false, reason: 'sem_tempo_neste_ciclo' };
  await statusRef.set({ startedAt: new Date(nowMs).toISOString() }, { merge: true });

  const projetos: ProjetoRadar[] = (await listAllPortalProjectsFromDb())
    .filter((p: any) => p.active !== false)
    .map((p: any) => ({ id: p.id, name: p.name, segment: p.segment, category: p.category, keywords: p.keywords || [], bingSeoKeywords: p.bingSeoKeywords || [] }));

  const avisos: string[] = [];
  const fontesMs = Math.min(25_000, options.budgetMs / 3);
  const [gt, sc, yt] = await Promise.all([
    comTempo(sinaisTrends(avisos), fontesMs, [] as Sinal[]),
    comTempo(sinaisSearchConsole(nowMs, avisos), fontesMs, [] as Sinal[]),
    comTempo(sinaisYoutube(projetos, nowMs, avisos), fontesMs, [] as Sinal[])
  ]);
  const sinais = [...gt, ...sc, ...yt];

  let oportunidades: Oportunidade[] = [];
  let metodo: 'ia' | 'palavra_chave' = 'palavra_chave';
  const iaLiberada = await isGlobalAutomationEnabled().catch(() => false);
  if (sinais.length && projetos.length && iaLiberada) {
    const restante = options.budgetMs - (Date.now() - startedAt) - 8_000;
    if (restante >= 20_000) {
      try {
        const texto = await chamarIA(promptRadar(sinais, projetos), Math.min(90_000, restante));
        if (respostaTemLista(texto)) {
          oportunidades = validarRespostaIA(texto, sinais, projetos);
          metodo = 'ia';
        } else {
          avisos.push('A IA não devolveu a lista no formato esperado: usei o casamento por palavra-chave.');
        }
      } catch (error) {
        avisos.push(`IA indisponível para o radar: ${sanitizeSecretText(error).slice(0, 120)}. Usei o casamento por palavra-chave.`);
      }
    }
  } else if (!iaLiberada) {
    avisos.push('Botão Mestre desligado: o radar não usou IA (só casamento por palavra-chave, sem Google Trends).');
  }
  if (metodo === 'palavra_chave') oportunidades = casarPorPalavraChave(sinais, projetos);

  const fontes = { google_trends: gt.length, search_console: sc.length, youtube: yt.length };
  const registro = {
    data: hoje, geradoEm: nowIso(), metodo, fontes,
    sinais: sinais.map((s) => ({ ...s, contexto: s.contexto || [] })).map(semUndefined),
    oportunidades: oportunidades.map(semUndefined),
    avisos
  };
  await db.collection(COLLECTIONS.trendRadar).doc(DOC_RADAR_ATUAL).set(registro);
  await db.collection(COLLECTIONS.trendRadar).doc(hoje).set(registro).catch(() => undefined);
  await statusRef.set({ date: hoje, finishedAt: nowIso(), metodo, sinais: sinais.length, oportunidades: oportunidades.length, durationMs: Date.now() - startedAt }, { merge: true });
  cache = null;
  return { ran: true, data: hoje, metodo, sinais: sinais.length, oportunidades: oportunidades.length, avisos };
}

/** Firestore recusa campos undefined. */
function semUndefined<T extends Record<string, any>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

let cache: { em: number; dados: any } | null = null;
const CACHE_MS = 10 * 60 * 1000;

async function radarAtual(): Promise<any | null> {
  if (cache && Date.now() - cache.em < CACHE_MS) return cache.dados;
  try {
    const snap = await firestore().collection(COLLECTIONS.trendRadar).doc(DOC_RADAR_ATUAL).get();
    const dados = snap?.exists ? snap.data() : null;
    cache = { em: Date.now(), dados };
    return dados;
  } catch {
    return null;
  }
}

export function limparCacheRadarParaTestes(): void { cache = null; }

export async function oportunidadesDoProjeto(projectId: string | undefined | null): Promise<Oportunidade[]> {
  const id = String(projectId || '').trim();
  if (!id) return [];
  const dados = await radarAtual();
  if (!dados) return [];
  const gerado = Date.parse(String(dados.geradoEm || ''));
  if (!Number.isFinite(gerado) || Date.now() - gerado > VALIDADE_RADAR_MS) return [];
  return (Array.isArray(dados.oportunidades) ? dados.oportunidades : []).filter((o: Oportunidade) => o.projectId === id);
}

/** Bloco do radar para o pedido à IA. Nunca derruba a geração: em erro devolve ''. */
export async function carregarBlocoRadar(projectId: string | undefined | null): Promise<string> {
  try { return blocoPromptRadar(await oportunidadesDoProjeto(projectId)); } catch { return ''; }
}

export async function temaAutopilotComRadar(projectId: string | undefined | null, padrao: string): Promise<string> {
  try { return temaDoAutopilot(await oportunidadesDoProjeto(projectId), padrao); } catch { return padrao; }
}

export async function painelRadar(): Promise<{ status: any; radar: any }> {
  const db = firestore();
  const [st, atual] = await Promise.all([
    db.collection(COLLECTIONS.systemSettings).doc(DOC_STATUS_RADAR).get().catch(() => null),
    db.collection(COLLECTIONS.trendRadar).doc(DOC_RADAR_ATUAL).get().catch(() => null)
  ]);
  return { status: st?.exists ? st.data() : null, radar: atual?.exists ? atual.data() : null };
}

