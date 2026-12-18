/**
 * Coletor de resultados + memória de aprendizado (parte que fala com banco e redes).
 *
 * - A cada 3 horas (pelo worker de 5 minutos) lê, pelas APIs oficiais, os números dos posts
 *   publicados nos últimos 30 dias (Facebook, Instagram, YouTube).
 * - Recalcula as lições de cada projeto e grava em `socialLearning/{projectId}`,
 *   com histórico do que mudou.
 * - Os geradores de post leem essas lições e aplicam sozinhos (sem fila de aprovação).
 *
 * Não usa IA (custo zero) e roda mesmo com o Botão Mestre desligado: só leitura.
 */
import { config } from '../config/index.js';
import { COLLECTIONS, firestore, nowIso } from './store.js';
import { ensureValidSocialAccessToken, findSocialConnection } from './social.js';
import { sanitizeSecretText } from './aiErrorDiagnostic.js';
import { avaliarLaboratorios, carregarBlocoRegrasLaboratorio } from './laboratorio.js';
import {
  type Aprendizado, type ItemMedido, type Licao, type Metricas, type RedeMedida,
  REDES_MEDIDAS, aprenderPadroes, blocoPromptAprendizado, diferencasLicoes, formatoDoConteudo,
  lerMetricasFacebook, lerMetricasInstagram, lerMetricasYoutube
} from './socialLearningCore.js';

export const COLECAO_APRENDIZADO = COLLECTIONS.socialLearning;
export const DOC_STATUS_APRENDIZADO = 'social_learning_status';
export const INTERVALO_COLETA_MS = 3 * 60 * 60 * 1000;
export const JANELA_DIAS = 30;
export const MAX_POSTS_POR_COLETA = 120;
export const MAX_CHAMADAS_POR_COLETA = 40;
const TIMEOUT_REDE_MS = 10_000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (input, init) => fetch(input, init);
export function setLearningFetchForTesting(fn: FetchLike | null): void {
  fetchImpl = fn || ((input, init) => fetch(input, init));
}

export interface ResultadoLeitura { ok: boolean; metricas?: Metricas; erro?: string; reconectar?: boolean; semPermissao?: boolean }

async function getJson(url: string, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_REDE_MS);
  try {
    const res = await fetchImpl(url, { headers, signal: controller.signal });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

const graph = (path: string) => `https://graph.facebook.com/${config.social.meta.graphVersion}/${path}`;

export async function lerMetricasDaRede(rede: RedeMedida, externalId: string, token: string): Promise<ResultadoLeitura> {
  const id = encodeURIComponent(externalId);
  try {
    if (rede === 'facebook') {
      // Do mais completo para o mais simples:
      // - comentários exigem a permissão pages_read_user_content (revisão da Meta), que o Portal não pede;
      // - fotos e vídeos não têm o campo "shares".
      // A primeira combinação aceita pela Meta vale; reações (curtidas) só precisam de pages_read_engagement.
      const reacoes = 'reactions.summary(total_count).limit(0)';
      const comentarios = 'comments.summary(total_count).limit(0)';
      const tentativas = [`${reacoes},${comentarios},shares`, `${reacoes},shares`, `${reacoes},${comentarios}`, reacoes];
      let r: { status: number; json: any } = { status: 0, json: {} };
      for (const campos of tentativas) {
        r = await getJson(graph(`${id}?fields=${encodeURIComponent(campos)}&access_token=${encodeURIComponent(token)}`));
        if (r.status < 400) return { ok: true, metricas: lerMetricasFacebook(r.json) };
        // Token inválido ou post apagado: não adianta tentar outras combinações.
        const code = r.json?.error?.code;
        if (r.status === 401 || code === 190 || code === 803) break;
      }
      return {
        ok: false,
        erro: sanitizeSecretText(r.json?.error?.message || `HTTP ${r.status}`).slice(0, 200),
        reconectar: r.status === 401 || r.json?.error?.code === 190,
        // (#10) / (#200): falta permissão no app da Meta. Vale para todos os posts: não adianta insistir.
        semPermissao: r.json?.error?.code === 10 || r.json?.error?.code === 200
      };
    }
    if (rede === 'instagram') {
      const r = await getJson(graph(`${id}?fields=like_count,comments_count&access_token=${encodeURIComponent(token)}`));
      if (r.status >= 400) return { ok: false, erro: sanitizeSecretText(r.json?.error?.message || `HTTP ${r.status}`).slice(0, 200), reconectar: r.status === 401 || r.json?.error?.code === 190, semPermissao: r.json?.error?.code === 10 || r.json?.error?.code === 200 };
      return { ok: true, metricas: lerMetricasInstagram(r.json) };
    }
    const r = await getJson(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${id}`, { Authorization: `Bearer ${token}` });
    if (r.status === 401 || r.status === 403) {
      return { ok: false, reconectar: true, erro: 'O YouTube precisa ser reconectado uma vez no Portal para liberar a leitura de resultados.' };
    }
    if (r.status >= 400) return { ok: false, erro: sanitizeSecretText(r.json?.error?.message || `HTTP ${r.status}`).slice(0, 200) };
    const m = lerMetricasYoutube(r.json);
    if (!m) return { ok: false, erro: 'Vídeo não encontrado no YouTube (pode ter sido apagado).' };
    return { ok: true, metricas: m };
  } catch (error) {
    return { ok: false, erro: sanitizeSecretText(error).slice(0, 200) };
  }
}

function brasiliaAgora(nowMs: number) {
  return new Date(nowMs).toISOString();
}

/** Posts publicados na janela, já com o resumo do conteúdo guardado no próprio post. */
async function postsPublicados(nowMs: number): Promise<any[]> {
  const desde = new Date(nowMs - JANELA_DIAS * 86_400_000).toISOString();
  const snap = await firestore().collection(COLLECTIONS.scheduledPosts)
    .where('publishedAt', '>=', desde)
    .orderBy('publishedAt', 'desc')
    .limit(MAX_POSTS_POR_COLETA)
    .get();
  return snap.docs
    .map((d: any) => ({ id: d.id, ref: d.ref, ...d.data() }))
    .filter((p: any) => p.status === 'published');
}

async function resumoConteudo(post: any): Promise<any> {
  if (post.aprendizado?.conteudo) return post.aprendizado.conteudo;
  if (!post.contentItemId) return { titulo: '', inicio: '', hashtags: 0, formato: 'texto' };
  const snap = await firestore().collection(COLLECTIONS.contentItems).doc(String(post.contentItemId)).get().catch(() => null);
  const c = snap?.exists ? snap.data() : {};
  return {
    titulo: String(c?.headline || c?.title || '').slice(0, 160),
    inicio: String(c?.body || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    hashtags: Array.isArray(c?.hashtags) ? c.hashtags.length : 0,
    formato: formatoDoConteudo(c),
    // Etiqueta do teste A/B (laboratório), quando o post fez parte de um.
    laboratorio: c?.metadata?.laboratorio || null
  };
}

export interface ResumoColeta {
  ran: boolean;
  reason?: string;
  postsNaJanela?: number;
  lidos?: number;
  falhas?: number;
  projetosAtualizados?: number;
  testesConcluidos?: number;
  avisos?: string[];
  motivosFalha?: Array<{ rede: string; erro: string; vezes: number }>;
}

/**
 * Lê os resultados e recalcula as lições. `force` ignora o intervalo de 3 horas (botão do painel).
 */
export async function coletarEAprender(options: { budgetMs: number; nowMs?: number; force?: boolean }): Promise<ResumoColeta> {
  const nowMs = options.nowMs ?? Date.now();
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(0, options.budgetMs - 3_000);
  const db = firestore();
  const statusRef = db.collection(COLLECTIONS.systemSettings).doc(DOC_STATUS_APRENDIZADO);

  if (!options.force) {
    const st = await statusRef.get().catch(() => null);
    const last = st?.exists ? Date.parse(String(st.data()?.lastRunAt || '')) : NaN;
    if (Number.isFinite(last) && nowMs - last < INTERVALO_COLETA_MS) return { ran: false, reason: 'aguardando_intervalo' };
  }
  if (options.budgetMs < 15_000) return { ran: false, reason: 'sem_tempo_neste_ciclo' };
  // Marca antes de trabalhar: dois workers ao mesmo tempo não repetem a coleta.
  await statusRef.set({ lastRunAt: brasiliaAgora(nowMs), runningSince: nowIso() }, { merge: true });

  const posts = await postsPublicados(nowMs);
  // Primeiro os que nunca foram lidos ou estão há mais tempo sem leitura.
  posts.sort((a, b) => String(a.aprendizado?.lidoEm || '').localeCompare(String(b.aprendizado?.lidoEm || '')));

  const tokens = new Map<string, { token: string } | { erro: string; reconectar?: boolean }>();
  const avisos = new Set<string>();
  // Motivos das falhas agrupados (rede + mensagem), para o painel mostrar o porquê.
  const motivos = new Map<string, { rede: string; erro: string; vezes: number }>();
  const anotarFalha = (rede: string, erro: string) => {
    const chave = `${rede}|${erro}`;
    const m = motivos.get(chave) || { rede, erro, vezes: 0 };
    m.vezes += 1;
    motivos.set(chave, m);
  };
  let chamadas = 0;
  let lidos = 0;
  let falhas = 0;
  // Rede que respondeu "falta permissão" para de ser consultada nesta rodada: as outras redes
  // (Instagram, YouTube) ficam com as chamadas, em vez de 40 tentativas iguais no Facebook.
  const semPermissao = new Set<RedeMedida>();

  const tokenPara = async (post: any, rede: RedeMedida) => {
    const chave = `${post.userId}|${post.companyId}|${rede}`;
    if (tokens.has(chave)) return tokens.get(chave)!;
    let valor: { token: string } | { erro: string; reconectar?: boolean };
    try {
      const conn = await findSocialConnection(String(post.userId || ''), String(post.companyId || ''), rede);
      if (!conn) valor = { erro: `Conta do ${rede} não está conectada.` };
      else valor = { token: await ensureValidSocialAccessToken(conn.docId) };
    } catch (error) {
      valor = { erro: sanitizeSecretText(error).slice(0, 200), reconectar: true };
    }
    tokens.set(chave, valor);
    return valor;
  };

  for (const post of posts) {
    if (Date.now() >= deadline || chamadas >= MAX_CHAMADAS_POR_COLETA) break;
    const resultados = (Array.isArray(post.publicationResults) ? post.publicationResults : [])
      .filter((r: any) => r?.success && r?.externalId && REDES_MEDIDAS.includes(r.provider));
    if (!resultados.length) continue;

    const conteudo = await resumoConteudo(post);
    const metricas: Record<string, Metricas> = { ...(post.aprendizado?.metricas || {}) };
    const erros: Record<string, string> = {};
    for (const r of resultados) {
      if (Date.now() >= deadline || chamadas >= MAX_CHAMADAS_POR_COLETA) break;
      const rede = r.provider as RedeMedida;
      if (semPermissao.has(rede)) continue;
      const tk = await tokenPara(post, rede);
      if ('erro' in tk) {
        erros[rede] = tk.erro;
        anotarFalha(rede, tk.erro);
        if (tk.reconectar) avisos.add(`Reconecte o ${rede} no Portal (Redes Sociais) para a IA ler os resultados.`);
        continue;
      }
      chamadas += 1;
      const lido = await lerMetricasDaRede(rede, String(r.externalId), tk.token);
      if (lido.ok && lido.metricas) {
        metricas[rede] = lido.metricas;
        lidos += 1;
      } else {
        falhas += 1;
        erros[rede] = lido.erro || 'Falha ao ler.';
        anotarFalha(rede, erros[rede]);
        if (lido.semPermissao) {
          semPermissao.add(rede);
          avisos.add(rede === 'facebook'
            ? 'Facebook: a Meta exige a permissão pages_read_user_content para ler as curtidas dos posts. Veja o passo a passo para liberar (uma vez só).'
            : `${rede}: falta uma permissão no app da Meta para ler os resultados.`);
        }
        if (lido.reconectar) avisos.add(rede === 'youtube'
          ? 'Reconecte o YouTube uma vez no Portal (Redes Sociais) para liberar a leitura de visualizações.'
          : `Reconecte o ${rede} no Portal (Redes Sociais) para a IA ler os resultados.`);
      }
    }
    // update troca o mapa inteiro: erros antigos de uma rede que voltou a funcionar não ficam para trás.
    await post.ref.update({ aprendizado: { conteudo, metricas, erros, lidoEm: nowIso() } }).catch(() => undefined);
    post.aprendizado = { conteudo, metricas, erros };
  }

  // Recalcula por projeto com tudo o que já foi medido (inclusive leituras de ciclos anteriores).
  const itensPorProjeto = new Map<string, ItemMedido[]>();
  for (const post of posts) {
    const a = post.aprendizado;
    if (!a?.metricas || !a?.conteudo) continue;
    const projectId = String(post.projectId || post.companyId || '');
    if (!projectId) continue;
    for (const rede of REDES_MEDIDAS) {
      const m = a.metricas[rede];
      if (!m) continue;
      const lista = itensPorProjeto.get(projectId) || [];
      lista.push({
        postId: post.id, projectId, rede,
        titulo: String(a.conteudo.titulo || ''), inicio: String(a.conteudo.inicio || ''),
        hashtags: Number(a.conteudo.hashtags || 0), formato: a.conteudo.formato || 'texto',
        publicadoEm: String(post.publishedAt || ''), metricas: m,
        laboratorio: a.conteudo.laboratorio || null
      });
      itensPorProjeto.set(projectId, lista);
    }
  }

  let projetosAtualizados = 0;
  for (const [projectId, itens] of itensPorProjeto) {
    const novo = aprenderPadroes(itens);
    const ref = db.collection(COLECAO_APRENDIZADO).doc(projectId);
    const atual = await ref.get().catch(() => null);
    const anterior = atual?.exists ? atual.data() : null;
    const dif = diferencasLicoes(anterior?.licoes as Licao[] | undefined, novo.licoes);
    const historico: any[] = Array.isArray(anterior?.historico) ? anterior.historico : [];
    if (dif.entrou.length || dif.saiu.length) {
      historico.unshift({ em: nowIso(), entrou: dif.entrou, saiu: dif.saiu, amostras: novo.amostras });
    }
    await ref.set({
      projectId, ...novo, atualizadoEm: nowIso(), historico: historico.slice(0, 20)
    });
    projetosAtualizados += 1;
  }

  // Laboratório A/B: conclui os testes que já têm dados (vencedor vira regra do projeto).
  let testesConcluidos = 0;
  try { testesConcluidos = await avaliarLaboratorios(itensPorProjeto, nowMs); } catch { testesConcluidos = 0; }

  const resumo: ResumoColeta = {
    ran: true, postsNaJanela: posts.length, lidos, falhas, projetosAtualizados, testesConcluidos, avisos: [...avisos],
    motivosFalha: [...motivos.values()].sort((a, b) => b.vezes - a.vezes).slice(0, 5)
  };
  await statusRef.set({ ...resumo, runningSince: null, finishedAt: nowIso(), durationMs: Date.now() - startedAt }, { merge: true }).catch(() => undefined);
  cacheBloco.clear();
  return resumo;
}

const cacheBloco = new Map<string, { em: number; texto: string }>();
const CACHE_MS = 10 * 60 * 1000;

/** Bloco de instruções aprendidas para o projeto. Nunca derruba a geração: em erro devolve ''. */
export async function carregarBlocoAprendizado(projectId: string | undefined | null): Promise<string> {
  const id = String(projectId || '').trim();
  if (!id) return '';
  const hit = cacheBloco.get(id);
  if (hit && Date.now() - hit.em < CACHE_MS) return hit.texto;
  try {
    const snap = await firestore().collection(COLECAO_APRENDIZADO).doc(id).get();
    const data = snap?.exists ? (snap.data() as Aprendizado) : null;
    // Regras provadas em teste A/B valem mesmo antes de o Aprendizado ter amostras suficientes.
    const texto = (data && data.status === 'pronto' ? blocoPromptAprendizado(data) : '') + await carregarBlocoRegrasLaboratorio(id);
    cacheBloco.set(id, { em: Date.now(), texto });
    return texto;
  } catch {
    return '';
  }
}

export function limparCacheAprendizadoParaTestes(): void {
  cacheBloco.clear();
}

/** Dados do painel: status da coleta + aprendizado de cada projeto. */
export async function painelAprendizado(): Promise<{ status: any; projetos: any[] }> {
  const db = firestore();
  const [st, snap] = await Promise.all([
    db.collection(COLLECTIONS.systemSettings).doc(DOC_STATUS_APRENDIZADO).get().catch(() => null),
    db.collection(COLECAO_APRENDIZADO).limit(50).get()
  ]);
  return {
    status: st?.exists ? st.data() : null,
    projetos: snap.docs.map((d: any) => ({ id: d.id, ...d.data() }))
  };
}
