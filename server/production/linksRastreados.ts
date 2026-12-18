/**
 * Monetização (entrega 5): links rastreados nos posts.
 *
 * Na hora de publicar, cada endereço (http/https) do texto do post vira um link curto do próprio
 * Portal: https://portal-vip-brasil.vercel.app/ir/<código>. Quem clica é redirecionado na hora para
 * o mesmo destino (com utm_source=rede), e o Portal conta o clique por post, rede, projeto e dia.
 *
 * Segurança: o destino fica guardado no servidor e só o servidor cria códigos (não existe
 * "redirecionador aberto"). Robôs de prévia (Facebook, WhatsApp, Google...) são redirecionados
 * mas não contam como clique. Nenhum dado pessoal de quem clica é guardado.
 */
import { createHash } from 'node:crypto';
import { config } from '../config/index.js';
import { COLLECTIONS, firestore, nowIso } from './store.js';

export const PREFIXO_LINK = '/ir/';
const URL_NO_TEXTO = /https?:\/\/[^\s<>"')\]]+/gi;

export function baseDoPortal(): string {
  return String(config.appUrl || 'https://portal-vip-brasil.vercel.app').replace(/\/+$/, '');
}

export function codigoDoLink(postId: string, provider: string, destino: string): string {
  return createHash('sha256').update(`${postId}|${provider}|${destino}`).digest('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
}

/** Robôs que abrem o link para montar a prévia ou indexar: redireciona, mas não conta. */
export function ehRobo(userAgent: string | undefined): boolean {
  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return true;
  return /facebookexternalhit|facebot|meta-externalagent|whatsapp|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|pinterest|googlebot|bingbot|yandex|baiduspider|duckduckbot|applebot|embedly|quora link preview|skypeuripreview|vkshare|redditbot|crawler|spider|bot\b|preview|curl\/|wget\/|python-requests|headless/.test(ua);
}

/** Destino final com utm (sem apagar utm que já exista). */
export function destinoComUtm(destino: string, provider: string, projectId: string): string {
  try {
    const u = new URL(destino);
    if (!u.searchParams.has('utm_source')) u.searchParams.set('utm_source', provider || 'social');
    if (!u.searchParams.has('utm_medium')) u.searchParams.set('utm_medium', 'social');
    if (!u.searchParams.has('utm_campaign')) u.searchParams.set('utm_campaign', `portalvip_${projectId || 'geral'}`);
    return u.toString();
  } catch {
    return destino;
  }
}

/** Endereços do texto que valem rastrear (não rastreia o próprio link curto de novo). */
export function urlsDoTexto(texto: string): string[] {
  const achadas = String(texto || '').match(URL_NO_TEXTO) || [];
  const base = baseDoPortal();
  return [...new Set(achadas.map((u) => u.replace(/[.,;:!?]+$/, '')))].filter((u) => !u.startsWith(`${base}${PREFIXO_LINK}`));
}

interface Contexto { postId: string; provider: string; projectId: string; titulo?: string }

/**
 * Troca os endereços de headline/body/cta pelo link rastreado e grava os códigos.
 * Nunca derruba a publicação: em qualquer erro devolve o conteúdo original.
 */
export async function comLinksRastreados<T extends Record<string, any>>(content: T, ctx: Contexto): Promise<T> {
  try {
    if (!ctx.postId || !ctx.provider) return content;
    const campos = ['headline', 'body', 'cta'] as const;
    const urls = new Set<string>();
    for (const c of campos) for (const u of urlsDoTexto(String(content?.[c] || ''))) urls.add(u);
    if (!urls.size) return content;
    const db = firestore();
    const troca = new Map<string, string>();
    for (const destino of urls) {
      const codigo = codigoDoLink(ctx.postId, ctx.provider, destino);
      const ref = db.collection(COLLECTIONS.trackedLinks).doc(codigo);
      const snap = await ref.get();
      if (!snap?.exists) {
        await ref.set({
          codigo, destino, postId: ctx.postId, provider: ctx.provider, projectId: ctx.projectId || '',
          titulo: String(ctx.titulo || '').slice(0, 160), cliques: 0, porDia: {}, criadoEm: nowIso()
        });
      }
      troca.set(destino, `${baseDoPortal()}${PREFIXO_LINK}${codigo}`);
    }
    const novo: Record<string, any> = { ...content };
    for (const c of campos) {
      let texto = String(content?.[c] || '');
      if (!texto) continue;
      // Troca as URLs mais longas primeiro (uma pode conter a outra).
      for (const destino of [...troca.keys()].sort((a, b) => b.length - a.length)) texto = texto.split(destino).join(troca.get(destino)!);
      novo[c] = texto;
    }
    return novo as T;
  } catch {
    return content;
  }
}

const dia = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

/** Registra o clique (se não for robô) e devolve o destino. null = código inexistente. */
export async function registrarClique(codigo: string, userAgent: string | undefined, nowMs = Date.now()): Promise<string | null> {
  if (!/^[A-Za-z0-9]{6,24}$/.test(String(codigo || ''))) return null;
  const ref = firestore().collection(COLLECTIONS.trackedLinks).doc(codigo);
  const snap = await ref.get();
  if (!snap?.exists) return null;
  const link: any = snap.data();
  if (!ehRobo(userAgent)) {
    const d = dia(nowMs);
    const porDia = { ...(link.porDia || {}) };
    porDia[d] = Number(porDia[d] || 0) + 1;
    // Guarda só os últimos 90 dias para o documento não crescer sem fim.
    const chaves = Object.keys(porDia).sort();
    for (const k of chaves.slice(0, Math.max(0, chaves.length - 90))) delete porDia[k];
    await ref.set({ cliques: Number(link.cliques || 0) + 1, porDia, ultimoClique: new Date(nowMs).toISOString() }, { merge: true }).catch(() => undefined);
  }
  return destinoComUtm(String(link.destino), String(link.provider || ''), String(link.projectId || ''));
}

export interface ResumoCliques {
  total7: number;
  total30: number;
  porProjeto: Array<{ projectId: string; c7: number; c30: number; links: number }>;
  porRede: Array<{ provider: string; c30: number }>;
  topPosts: Array<{ titulo: string; provider: string; projectId: string; cliques: number; destino: string }>;
  links: number;
}

export function resumirCliques(links: any[], nowMs: number): ResumoCliques {
  const limite7 = dia(nowMs - 6 * 86_400_000);
  const limite30 = dia(nowMs - 29 * 86_400_000);
  const projetos = new Map<string, { c7: number; c30: number; links: number }>();
  const redes = new Map<string, number>();
  let total7 = 0;
  let total30 = 0;
  const top: ResumoCliques['topPosts'] = [];
  for (const l of links) {
    let c7 = 0;
    let c30 = 0;
    for (const [d, n] of Object.entries(l.porDia || {})) {
      if (d >= limite30) c30 += Number(n) || 0;
      if (d >= limite7) c7 += Number(n) || 0;
    }
    total7 += c7;
    total30 += c30;
    const p = projetos.get(l.projectId || '') || { c7: 0, c30: 0, links: 0 };
    p.c7 += c7; p.c30 += c30; p.links += 1;
    projetos.set(l.projectId || '', p);
    redes.set(l.provider || '', (redes.get(l.provider || '') || 0) + c30);
    if (c30 > 0) top.push({ titulo: l.titulo || '', provider: l.provider || '', projectId: l.projectId || '', cliques: c30, destino: l.destino || '' });
  }
  return {
    total7, total30, links: links.length,
    porProjeto: [...projetos.entries()].map(([projectId, v]) => ({ projectId, ...v })).sort((a, b) => b.c30 - a.c30),
    porRede: [...redes.entries()].map(([provider, c30]) => ({ provider, c30 })).sort((a, b) => b.c30 - a.c30),
    topPosts: top.sort((a, b) => b.cliques - a.cliques).slice(0, 10)
  };
}

export async function painelMonetizacao(nowMs = Date.now()): Promise<ResumoCliques & { atualizadoEm: string }> {
  const desde = new Date(nowMs - 45 * 86_400_000).toISOString();
  const snap = await firestore().collection(COLLECTIONS.trackedLinks).where('criadoEm', '>=', desde).limit(1000).get();
  return { ...resumirCliques(snap.docs.map((d: any) => d.data()), nowMs), atualizadoEm: new Date(nowMs).toISOString() };
}
