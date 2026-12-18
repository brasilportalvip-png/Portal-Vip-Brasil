/**
 * Investigador de algoritmos (lógica pura).
 *
 * Lê os canais OFICIAIS das plataformas (Meta Newsroom, blog do YouTube, Google Search Central),
 * e a IA separa o que muda a distribuição de conteúdo (alcance, formatos, regras, SEO).
 * Toda descoberta guarda fonte, link, data e nível de confiança; o que não aponta para uma
 * notícia real é descartado. Nada de "segredo do algoritmo": só o que as próprias empresas publicaram.
 */
import { createHash } from 'node:crypto';
import { desescapar, tag, tags } from './radarCore.js';

export type Plataforma = 'facebook' | 'instagram' | 'youtube' | 'google' | 'whatsapp' | 'threads' | 'geral';
export const PLATAFORMAS: readonly Plataforma[] = ['facebook', 'instagram', 'youtube', 'google', 'whatsapp', 'threads', 'geral'];

export interface Fonte { id: string; nome: string; url: string }

/** Feeds RSS oficiais (conferidos em 18/12/2026). TikTok e Instagram não publicam RSS próprio. */
export const FONTES: Fonte[] = [
  { id: 'meta', nome: 'Meta Newsroom (Facebook, Instagram, WhatsApp, Threads)', url: 'https://about.fb.com/news/feed/' },
  { id: 'youtube', nome: 'Blog oficial do YouTube', url: 'https://blog.youtube/rss/' },
  { id: 'google', nome: 'Google Search Central (SEO)', url: 'https://developers.google.com/search/blog/feed.xml' }
];

export interface Noticia { id: string; fonte: string; titulo: string; link: string; data: string; resumo: string }

export interface Descoberta {
  noticiaId: string;
  fonte: string;
  link: string;
  data: string;
  plataforma: Plataforma;
  titulo: string;
  oQueMudou: string;
  impacto: string;
  /** Instrução prática para os posts; vazio quando a novidade é só informativa. */
  recomendacao: string;
  /**
   * "post": muda como o texto/formato do post deve ser escrito (entra no pedido à IA).
   * "acao_manual": algo que a pessoa faz fora do post (ferramenta, relatório, configuração) — só aparece no painel.
   */
  tipo: 'post' | 'acao_manual';
  confianca: 'confirmado_oficial' | 'indicio';
  relevancia: number;
  descobertoEm: string;
}

export const VALIDADE_DESCOBERTA_MS = 60 * 24 * 60 * 60 * 1000;
export const JANELA_NOTICIAS_DIAS = 21;

export function idNoticia(link: string): string {
  return createHash('sha256').update(String(link || '')).digest('hex').slice(0, 16);
}

function semHtml(s: string): string {
  return desescapar(String(s || '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function lerFeed(xml: string, fonte: Fonte, limite = 20): Noticia[] {
  return tags(String(xml || ''), 'item').slice(0, limite).map((item) => {
    const link = tag(item, 'link').trim();
    const data = Date.parse(tag(item, 'pubDate'));
    return {
      id: idNoticia(link),
      fonte: fonte.id,
      titulo: semHtml(tag(item, 'title')).slice(0, 200),
      link,
      data: Number.isFinite(data) ? new Date(data).toISOString() : '',
      resumo: semHtml(tag(item, 'description')).slice(0, 400)
    };
  }).filter((n) => n.titulo && /^https:\/\//.test(n.link));
}

export function recentes(noticias: Noticia[], nowMs: number, dias = JANELA_NOTICIAS_DIAS): Noticia[] {
  return noticias.filter((n) => {
    const t = Date.parse(n.data);
    return Number.isFinite(t) && nowMs - t <= dias * 86_400_000 && t <= nowMs + 86_400_000;
  });
}

export function promptInvestigador(noticias: Noticia[], fontes: Fonte[] = FONTES): string {
  const nomes = new Map(fontes.map((f) => [f.id, f.nome]));
  const lista = noticias.map((n) => `- [${n.id}] (${nomes.get(n.fonte) || n.fonte}, ${n.data.slice(0, 10)}) ${n.titulo} — ${n.resumo}`).join('\n');
  return `Você é o investigador de algoritmos do Portal Vip Brasil, que publica posts de 12 projetos no Facebook, Instagram e YouTube e artigos de blog para o Google.

NOTÍCIAS OFICIAIS RECENTES (publicadas pelas próprias empresas; use somente estas):
${lista}

Tarefa: selecione SOMENTE as notícias que mudam algo para quem publica conteúdo: alcance/distribuição, formatos (Reels, Shorts, Stories, vídeos longos), regras e políticas de conteúdo, ferramentas para criadores, monetização de criadores, busca/SEO.
Ignore notícias corporativas, de segurança, de produtos sem efeito para quem publica, eventos e celebridades.
Regras obrigatórias:
1. Não invente nada além do que a notícia diz. Se a notícia não diz como afeta o alcance, não afirme que afeta.
2. "confianca": "confirmado_oficial" só quando a própria notícia afirma a mudança; senão "indicio".
3. "recomendacao": uma instrução curta e prática (ex.: "No Instagram, prefira Reels de até 90 s com legenda no vídeo."). Deixe vazio se não houver ação prática.
   "tipo": "post" SOMENTE quando a recomendação muda como o texto ou o formato de um post deve ser escrito por quem gera o post (título, legenda, tamanho, formato, chamada). Use "acao_manual" para tudo que é feito fora do post: usar uma ferramenta ou app, ver um relatório, configurar uma conta, testar miniaturas, integrar uma API.
4. Cada descoberta deve citar o id exato da notícia.
Escreva tudo em português do Brasil ("titulo" = título da notícia traduzido).
Responda SOMENTE JSON: {"descobertas":[{"noticiaId":"","titulo":"","plataforma":"facebook|instagram|youtube|google|whatsapp|threads|geral","oQueMudou":"","impacto":"","recomendacao":"","tipo":"post|acao_manual","confianca":"confirmado_oficial|indicio","relevancia":1}]}
Se nenhuma notícia for relevante, responda {"descobertas":[]}.`;
}

/** Extrai a lista mesmo com cercas de código, texto em volta ou resposta cortada. */
export function extrairDescobertas(texto: string): any[] | null {
  const bruto = String(texto || '').replace(/```(?:json)?/gi, '').trim();
  const tentar = (s: string) => { try { const j = JSON.parse(s); return Array.isArray(j?.descobertas) ? j.descobertas : null; } catch { return null; } };
  const direto = tentar(bruto);
  if (direto) return direto;
  const i = bruto.indexOf('{');
  const f = bruto.lastIndexOf('}');
  if (i >= 0 && f > i) { const meio = tentar(bruto.slice(i, f + 1)); if (meio) return meio; }
  if (!/"descobertas"|"noticiaId"/.test(bruto)) return null;
  const itens: any[] = [];
  for (const m of bruto.match(/\{[^{}]*"noticiaId"[^{}]*\}/g) || []) { try { itens.push(JSON.parse(m)); } catch { /* cortado */ } }
  return itens;
}

export function validarDescobertas(texto: string, noticias: Noticia[], nowIso: string): Descoberta[] | null {
  const lista = extrairDescobertas(texto);
  if (lista === null) return null;
  const porId = new Map(noticias.map((n) => [n.id, n]));
  const out: Descoberta[] = [];
  const vistos = new Set<string>();
  for (const d of lista) {
    const n = porId.get(String(d?.noticiaId || ''));
    if (!n || vistos.has(n.id)) continue;
    const oQueMudou = String(d?.oQueMudou || '').trim().slice(0, 300);
    if (!oQueMudou) continue;
    const plataforma = (PLATAFORMAS as readonly string[]).includes(String(d?.plataforma)) ? d.plataforma as Plataforma : 'geral';
    vistos.add(n.id);
    out.push({
      noticiaId: n.id, fonte: n.fonte, link: n.link, data: n.data, plataforma,
      // Título traduzido pela IA; sem tradução, fica o original da fonte.
      titulo: String(d?.titulo || '').trim().slice(0, 200) || n.titulo,
      oQueMudou,
      impacto: String(d?.impacto || '').trim().slice(0, 300),
      recomendacao: String(d?.recomendacao || '').trim().slice(0, 240),
      // Na dúvida, não entra no pedido do post (só no painel).
      tipo: d?.tipo === 'post' ? 'post' : 'acao_manual',
      confianca: d?.confianca === 'confirmado_oficial' ? 'confirmado_oficial' : 'indicio',
      relevancia: Math.min(5, Math.max(1, Math.round(Number(d?.relevancia) || 3))),
      descobertoEm: nowIso
    });
  }
  return out;
}

/** Junta as novas na memória (sem repetir notícia), mais novas primeiro, até 60. */
export function juntarMemoria(antigas: Descoberta[], novas: Descoberta[], limite = 60): Descoberta[] {
  const vistos = new Set<string>();
  const todas = [...novas, ...(antigas || [])].filter((d) => (vistos.has(d.noticiaId) ? false : (vistos.add(d.noticiaId), true)));
  return todas.sort((a, b) => String(b.data).localeCompare(String(a.data))).slice(0, limite);
}

/** Recomendações em vigor para os posts: tipo "post", relevância 3+, publicadas há menos de 60 dias. Descobertas antigas sem tipo não entram. */
export function recomendacoesAtivas(descobertas: Descoberta[], nowMs: number): Descoberta[] {
  return (descobertas || [])
    .filter((d) => d.recomendacao && d.tipo === 'post' && d.relevancia >= 3 && Number.isFinite(Date.parse(d.data)) && nowMs - Date.parse(d.data) <= VALIDADE_DESCOBERTA_MS)
    .sort((a, b) => b.relevancia - a.relevancia || String(b.data).localeCompare(String(a.data)))
    .slice(0, 4);
}

export function blocoPromptInvestigador(ativas: Descoberta[]): string {
  if (!ativas.length) return '';
  const linhas = ativas.map((d) => `- ${d.recomendacao} (${d.plataforma}; fonte oficial de ${d.data.slice(0, 10)}${d.confianca === 'indicio' ? '; indício, não confirmado' : ''})`);
  return `\n\nNOVIDADES OFICIAIS DAS REDES (investigador de algoritmos; aplique quando combinar com a rede do post):\n${linhas.join('\n')}`;
}
