/**
 * Investigador de algoritmos (parte que fala com redes, banco e IA).
 *
 * 1x por dia (a partir das 8h de Brasília, pelo worker de 5 minutos):
 * - lê os feeds oficiais (Meta Newsroom, blog do YouTube, Google Search Central);
 * - só as notícias ainda não analisadas vão para a IA (1 chamada por dia, só com o Botão Mestre ligado);
 * - as descobertas ficam na memória `algorithmIntel/memoria` com fonte, link, data e confiança;
 * - as recomendações em vigor entram sozinhas no pedido de todos os posts.
 */
import { COLLECTIONS, firestore, nowIso } from './store.js';
import { isGlobalAutomationEnabled } from './automationGate.js';
import { sanitizeSecretText } from './aiErrorDiagnostic.js';
import { dataBrasilia, horaBrasiliaRadar } from './radarCore.js';
import {
  type Descoberta, type Noticia, FONTES, blocoPromptInvestigador, juntarMemoria, lerFeed, promptInvestigador,
  recentes, recomendacoesAtivas, validarDescobertas
} from './investigadorCore.js';

export const DOC_MEMORIA = 'memoria';
export const DOC_STATUS_INVESTIGADOR = 'algorithm_intel_status';
export const HORA_INICIO_INVESTIGADOR = 8;
const TIMEOUT_FEED_MS = 12_000;
const MAX_NOTICIAS_POR_ANALISE = 25;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (input, init) => fetch(input, init);
type AiLike = (prompt: string, timeoutMs: number) => Promise<string>;
let aiImpl: AiLike | null = null;
export function setInvestigadorDepsForTesting(deps: { fetch?: FetchLike | null; ai?: AiLike | null }): void {
  if ('fetch' in deps) fetchImpl = deps.fetch || ((i, n) => fetch(i, n));
  if ('ai' in deps) aiImpl = deps.ai || null;
}

async function chamarIA(prompt: string, timeoutMs: number): Promise<string> {
  if (aiImpl) return aiImpl(prompt, timeoutMs);
  const { executeAiWith2SecAntiFall } = await import('./antiFallEngine.js');
  const r = await executeAiWith2SecAntiFall({
    prompt,
    systemInstruction: 'Você é um analista rigoroso de mudanças nas plataformas digitais. Só afirma o que a fonte oficial diz.',
    jsonOutput: true,
    maxTokens: 8192,
    timeoutMs
  });
  return r.text;
}

async function lerFonte(url: string): Promise<{ ok: boolean; xml: string; erro?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_FEED_MS);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, headers: { 'User-Agent': 'PortalVipBrasil-Investigador/1.0', Accept: 'application/rss+xml, application/xml, text/xml' } });
    if (!res.ok) return { ok: false, xml: '', erro: `HTTP ${res.status}` };
    return { ok: true, xml: await res.text() };
  } catch (error) {
    return { ok: false, xml: '', erro: sanitizeSecretText(error).slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}

export interface ResumoInvestigador {
  ran: boolean;
  reason?: string;
  noticias?: number;
  novas?: number;
  descobertas?: number;
  analisadoPelaIA?: boolean;
  avisos?: string[];
}

export async function investigar(options: { budgetMs: number; nowMs?: number; force?: boolean }): Promise<ResumoInvestigador> {
  const nowMs = options.nowMs ?? Date.now();
  const startedAt = Date.now();
  const db = firestore();
  const hoje = dataBrasilia(nowMs);
  const statusRef = db.collection(COLLECTIONS.systemSettings).doc(DOC_STATUS_INVESTIGADOR);

  if (!options.force) {
    if (horaBrasiliaRadar(nowMs) < HORA_INICIO_INVESTIGADOR) return { ran: false, reason: 'antes_das_8h' };
    const st = await statusRef.get().catch(() => null);
    const d = st?.exists ? st.data() : null;
    if (d?.date === hoje) return { ran: false, reason: 'ja_rodou_hoje' };
    const tentou = Date.parse(String(d?.startedAt || ''));
    if (Number.isFinite(tentou) && nowMs - tentou < 30 * 60 * 1000) return { ran: false, reason: 'tentativa_recente' };
  }
  if (options.budgetMs < 40_000) return { ran: false, reason: 'sem_tempo_neste_ciclo' };
  await statusRef.set({ startedAt: new Date(nowMs).toISOString() }, { merge: true });

  const avisos: string[] = [];
  const lidas = await Promise.all(FONTES.map(async (f) => ({ f, r: await lerFonte(f.url) })));
  const noticias: Noticia[] = [];
  const porFonte: Record<string, number> = {};
  for (const { f, r } of lidas) {
    if (!r.ok) { avisos.push(`${f.nome}: não respondeu (${r.erro}).`); porFonte[f.id] = 0; continue; }
    const lista = recentes(lerFeed(r.xml, f), nowMs);
    porFonte[f.id] = lista.length;
    noticias.push(...lista);
  }

  const memRef = db.collection(COLLECTIONS.algorithmIntel).doc(DOC_MEMORIA);
  const memSnap = await memRef.get().catch(() => null);
  const mem: any = memSnap?.exists ? memSnap.data() : {};
  const vistos = new Set<string>(Array.isArray(mem?.analisadas) ? mem.analisadas : []);
  const novas = noticias.filter((n) => !vistos.has(n.id)).slice(0, MAX_NOTICIAS_POR_ANALISE);

  let descobertasNovas: Descoberta[] = [];
  let analisadoPelaIA = false;
  const iaLiberada = await isGlobalAutomationEnabled().catch(() => false);
  if (novas.length && iaLiberada) {
    const restante = options.budgetMs - (Date.now() - startedAt) - 8_000;
    if (restante >= 20_000) {
      try {
        const texto = await chamarIA(promptInvestigador(novas), Math.min(90_000, restante));
        const validas = validarDescobertas(texto, novas, nowIso());
        if (validas === null) {
          avisos.push('A IA não devolveu as descobertas no formato esperado; as notícias serão analisadas de novo amanhã.');
        } else {
          descobertasNovas = validas;
          analisadoPelaIA = true;
          novas.forEach((n) => vistos.add(n.id));
        }
      } catch (error) {
        avisos.push(`IA indisponível para o investigador: ${sanitizeSecretText(error).slice(0, 120)}. Tenta de novo amanhã.`);
      }
    } else {
      avisos.push('Sem tempo neste ciclo para a análise da IA; tenta de novo amanhã.');
    }
  } else if (novas.length && !iaLiberada) {
    avisos.push('Botão Mestre desligado: as notícias foram lidas, mas a IA não analisou (nenhuma recomendação nova).');
  }

  const memoria = juntarMemoria(Array.isArray(mem?.descobertas) ? mem.descobertas : [], descobertasNovas);
  const historico: any[] = Array.isArray(mem?.historico) ? mem.historico : [];
  historico.unshift({ em: nowIso(), noticias: noticias.length, novas: novas.length, descobertas: descobertasNovas.length, analisadoPelaIA });
  await memRef.set({
    descobertas: memoria,
    analisadas: [...vistos].slice(-500),
    ultimasNoticias: noticias.slice(0, 40),
    porFonte,
    avisos,
    historico: historico.slice(0, 30),
    atualizadoEm: nowIso()
  });
  await statusRef.set({ date: hoje, finishedAt: nowIso(), durationMs: Date.now() - startedAt }, { merge: true });
  cache = null;
  return { ran: true, noticias: noticias.length, novas: novas.length, descobertas: descobertasNovas.length, analisadoPelaIA, avisos };
}

let cache: { em: number; texto: string } | null = null;
const CACHE_MS = 10 * 60 * 1000;
export function limparCacheInvestigadorParaTestes(): void { cache = null; }

/** Recomendações oficiais em vigor para o pedido à IA. Em erro devolve ''. */
export async function carregarBlocoInvestigador(): Promise<string> {
  if (cache && Date.now() - cache.em < CACHE_MS) return cache.texto;
  try {
    const snap = await firestore().collection(COLLECTIONS.algorithmIntel).doc(DOC_MEMORIA).get();
    const mem: any = snap?.exists ? snap.data() : null;
    const texto = mem ? blocoPromptInvestigador(recomendacoesAtivas(mem.descobertas || [], Date.now())) : '';
    cache = { em: Date.now(), texto };
    return texto;
  } catch {
    return '';
  }
}

export async function painelInvestigador(): Promise<any> {
  const db = firestore();
  const [mem, st] = await Promise.all([
    db.collection(COLLECTIONS.algorithmIntel).doc(DOC_MEMORIA).get().catch(() => null),
    db.collection(COLLECTIONS.systemSettings).doc(DOC_STATUS_INVESTIGADOR).get().catch(() => null)
  ]);
  const m: any = mem?.exists ? mem.data() : null;
  return {
    status: st?.exists ? st.data() : null,
    fontes: FONTES.map((f) => ({ ...f, noticias: m?.porFonte?.[f.id] ?? null })),
    descobertas: m?.descobertas || [],
    ativas: m ? recomendacoesAtivas(m.descobertas || [], Date.now()).map((d) => d.noticiaId) : [],
    ultimasNoticias: m?.ultimasNoticias || [],
    avisos: m?.avisos || [],
    historico: m?.historico || [],
    atualizadoEm: m?.atualizadoEm || null
  };
}
