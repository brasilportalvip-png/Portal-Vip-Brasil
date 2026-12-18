/**
 * Radar de tendências (lógica pura, sem banco e sem rede).
 *
 * Junta sinais públicos e oficiais (Google Trends Brasil, buscas do próprio site no Search Console,
 * vídeos recentes do YouTube) e decide, por projeto, quais viram oportunidade.
 * Regra do plano: popularidade não é oportunidade. Só entra o que tem ligação real com o projeto,
 * e toda oportunidade aponta para o sinal de onde veio (nada inventado).
 */

export type FonteSinal = 'google_trends' | 'search_console' | 'youtube';

export interface Sinal {
  id: string;
  fonte: FonteSinal;
  texto: string;
  /** Detalhe curto: tráfego aproximado, crescimento de buscas, visualizações. */
  detalhe: string;
  /** Contexto extra (títulos de notícia, título do vídeo). */
  contexto?: string[];
  url?: string;
  /** Projeto de origem, quando o sinal já nasce ligado a um projeto (YouTube por palavra-chave). */
  projectId?: string;
}

export interface ProjetoRadar {
  id: string;
  name: string;
  segment?: string;
  category?: string;
  keywords?: string[];
  bingSeoKeywords?: string[];
}

export interface Oportunidade {
  projectId: string;
  tema: string;
  angulo: string;
  porque: string;
  forca: number;
  sinalId: string;
  fonte: FonteSinal;
  detalhe: string;
  url?: string;
  metodo: 'ia' | 'palavra_chave';
}

export const FONTE_NOME: Record<FonteSinal, string> = {
  google_trends: 'Google Trends Brasil',
  search_console: 'Buscas no Google que chegam ao Portal',
  youtube: 'YouTube (vídeos recentes)'
};

const ENTIDADES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'" };
export function desescapar(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(amp|lt|gt|quot|apos|#39);/g, (m) => ENTIDADES[m] || m)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

export function tag(xml: string, nome: string): string {
  const m = xml.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`));
  return m ? desescapar(m[1]) : '';
}

export function tags(xml: string, nome: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}

/** RSS oficial de tendências do dia: https://trends.google.com/trending/rss?geo=BR */
export function lerTrendsRss(xml: string, limite = 25): Sinal[] {
  return tags(String(xml || ''), 'item').slice(0, limite).map((item, i) => {
    const titulo = tag(item, 'title');
    const trafego = tag(item, 'ht:approx_traffic');
    const noticias = tags(item, 'ht:news_item').map((n) => tag(n, 'ht:news_item_title')).filter(Boolean).slice(0, 3);
    return {
      id: `gt${i + 1}`,
      fonte: 'google_trends' as const,
      texto: titulo.slice(0, 120),
      detalhe: trafego ? `${trafego} buscas` : 'em alta hoje',
      contexto: noticias.map((t) => t.slice(0, 160)),
      url: titulo ? `https://trends.google.com/trends/explore?geo=BR&q=${encodeURIComponent(titulo)}` : undefined
    };
  }).filter((s) => s.texto);
}

export interface LinhaBusca { keys: string[]; impressions: number; clicks: number }

/**
 * Buscas que estão crescendo: compara os últimos 7 dias com os 7 anteriores.
 * Entra quando tem pelo menos 10 aparições e cresceu 50% (ou é nova).
 */
export function buscasEmAlta(atual: LinhaBusca[], anterior: LinhaBusca[], limite = 15): Sinal[] {
  const antes = new Map<string, number>();
  for (const l of anterior || []) antes.set(String(l.keys?.[0] || '').toLowerCase(), Number(l.impressions) || 0);
  const lista = (atual || [])
    .map((l) => {
      const q = String(l.keys?.[0] || '').trim();
      const agora = Number(l.impressions) || 0;
      const prev = antes.get(q.toLowerCase()) || 0;
      const cresc = prev > 0 ? (agora - prev) / prev : Infinity;
      return { q, agora, prev, cresc, cliques: Number(l.clicks) || 0 };
    })
    .filter((x) => x.q && x.agora >= 10 && x.cresc >= 0.5)
    .sort((a, b) => (b.agora - b.prev) - (a.agora - a.prev))
    .slice(0, limite);
  return lista.map((x, i) => ({
    id: `sc${i + 1}`,
    fonte: 'search_console' as const,
    texto: x.q.slice(0, 120),
    detalhe: x.prev > 0
      ? `${x.agora} aparições no Google em 7 dias (+${Math.round(x.cresc * 100)}%)`
      : `${x.agora} aparições no Google em 7 dias (busca nova)`
  }));
}

/**
 * Título em espanhol (o YouTube trata relevanceLanguage=pt só como preferência).
 * Palavras que não existem em português: los, las, hoy, qué/cómo (com acento), del, el, una, muy, "y" isolado, "ñ".
 */
export function pareceEspanhol(titulo: string): boolean {
  const t = ` ${String(titulo || '').toLowerCase()} `;
  if (t.includes('ñ')) return true;
  return /\s(los|las|hoy|qué|cómo|del|y|el|es la|lo que|para los|una|muy)\s/.test(t.replace(/[^\p{L}\s]/gu, ' '));
}

/** YouTube search.list → sinais ligados ao projeto que gerou a busca. Ignora os próprios canais e vídeos em espanhol. */
export function lerBuscaYoutube(json: any, projectId: string, prefixo: string, canaisProprios: string[] = []): Sinal[] {
  const proprios = new Set(canaisProprios.filter(Boolean));
  const itens = (Array.isArray(json?.items) ? json.items : []).filter((it: any) => {
    const canal = String(it?.snippet?.channelId || '');
    const titulo = desescapar(String(it?.snippet?.title || ''));
    return !(canal && proprios.has(canal)) && !pareceEspanhol(titulo);
  });
  return itens.slice(0, 3).map((it: any, i: number) => {
    const titulo = desescapar(String(it?.snippet?.title || ''));
    const canal = desescapar(String(it?.snippet?.channelTitle || ''));
    const id = String(it?.id?.videoId || '');
    return {
      id: `${prefixo}${i + 1}`,
      fonte: 'youtube' as const,
      texto: titulo.slice(0, 140),
      detalhe: canal ? `vídeo recente do canal ${canal.slice(0, 60)}` : 'vídeo recente',
      url: id ? `https://www.youtube.com/watch?v=${encodeURIComponent(id)}` : undefined,
      projectId
    };
  }).filter((s: Sinal) => s.texto);
}

export function normalizar(s: string): string {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const PALAVRAS_VAZIAS = new Set(['como', 'para', 'online', 'gratis', 'gratuito', 'brasil', 'melhor', 'portal', 'site', 'app', 'aplicativo', 'oficial', 'sobre', 'mais', 'voce', 'seus', 'suas', 'hoje', 'agora', 'guia', 'com', 'sem', 'que', 'dos', 'das',
  // Comuns demais para ligar um assunto a um projeto sozinhas (ex.: "responde", "santo", "maria", "magia").
  'responde', 'resposta', 'respostas', 'santo', 'santa', 'maria', 'magia', 'diaria', 'diario', 'consulta', 'consultas', 'servico', 'servicos', 'conteudo', 'marketing', 'digital', 'sites', 'sistema', 'projeto']);

/** Palavras fortes do projeto (sem palavras genéricas), para o casamento sem IA. */
export function palavrasDoProjeto(p: ProjetoRadar): string[] {
  const todas = [...(p.keywords || []), ...(p.bingSeoKeywords || []), p.segment || ''].map(normalizar).join(' ').split(' ');
  return [...new Set(todas.filter((w) => w.length >= 5 && !PALAVRAS_VAZIAS.has(w)))];
}

/**
 * Casamento sem IA (Botão Mestre desligado ou IA indisponível): o sinal precisa conter uma palavra
 * forte do projeto. Google Trends fica de fora aqui: sem a IA não dá para filtrar notícias de
 * tragédia ou crime, então só entram buscas do próprio site e vídeos do nicho.
 */
export function casarPorPalavraChave(sinais: Sinal[], projetos: ProjetoRadar[]): Oportunidade[] {
  const out: Oportunidade[] = [];
  sinais = sinais.filter((s) => s.fonte !== 'google_trends');
  for (const p of projetos) {
    const palavras = palavrasDoProjeto(p);
    if (!palavras.length) continue;
    for (const s of sinais) {
      if (s.projectId && s.projectId !== p.id) continue;
      const alvo = ` ${normalizar([s.texto, ...(s.contexto || [])].join(' '))} `;
      // Primeiro a frase inteira da palavra-chave (ex.: "maria padilha", "sao cipriano"); depois palavra forte.
      const frases = [...(p.keywords || []), ...(p.bingSeoKeywords || [])].map(normalizar).filter((f) => f.includes(' ') && f.length >= 8);
      const achou = frases.find((f) => alvo.includes(` ${f} `)) || palavras.find((w) => alvo.includes(` ${w} `) || alvo.includes(` ${w}s `));
      if (!achou) continue;
      out.push({
        projectId: p.id,
        tema: s.texto,
        angulo: `Conectar "${s.texto}" ao que ${p.name} oferece, sem prometer o que o projeto não faz.`,
        porque: `O assunto cita "${achou}", ligado ao projeto.`,
        forca: s.fonte === 'search_console' ? 4 : 3,
        sinalId: s.id, fonte: s.fonte, detalhe: s.detalhe, url: s.url, metodo: 'palavra_chave'
      });
    }
  }
  return limitarPorProjeto(out);
}

export function limitarPorProjeto(ops: Oportunidade[], max = 3): Oportunidade[] {
  const porProjeto = new Map<string, Oportunidade[]>();
  for (const o of ops) {
    const l = porProjeto.get(o.projectId) || [];
    if (l.some((x) => normalizar(x.tema) === normalizar(o.tema))) continue;
    l.push(o);
    porProjeto.set(o.projectId, l);
  }
  return [...porProjeto.values()].flatMap((l) => l.sort((a, b) => b.forca - a.forca).slice(0, max));
}

export function promptRadar(sinais: Sinal[], projetos: ProjetoRadar[]): string {
  const ps = projetos.map((p) => `- id=${p.id} | ${p.name} | ${p.segment || p.category || ''} | palavras: ${[...(p.keywords || []), ...(p.bingSeoKeywords || [])].slice(0, 10).join(', ')}`).join('\n');
  const ss = sinais.map((s) => `- [${s.id}] (${FONTE_NOME[s.fonte]}${s.projectId ? `, buscado para ${s.projectId}` : ''}) ${s.texto} — ${s.detalhe}${s.contexto?.length ? ` | notícias: ${s.contexto.join(' / ')}` : ''}`).join('\n');
  return `Você é o radar de oportunidades de conteúdo do Portal Vip Brasil.

PROJETOS:
${ps}

SINAIS DE HOJE (dados reais; use somente estes):
${ss}

Tarefa: para cada projeto, escolha no máximo 3 sinais que tenham ligação REAL e natural com o tema do projeto e que rendam um post útil hoje.
Regras obrigatórias:
1. Popularidade não é oportunidade: se o sinal não tem relação verdadeira com o projeto, NÃO use. É normal um projeto ficar sem nenhuma oportunidade.
2. Nunca use tragédias, mortes, crimes, doenças, acidentes, política partidária ou pessoas em situação delicada como gancho.
3. Não invente fatos, números ou notícias além do que está no sinal.
4. Cada oportunidade deve citar o id exato do sinal (ex.: "gt3", "sc1", "yt2_1").
Responda SOMENTE JSON: {"oportunidades":[{"projectId":"","sinalId":"","tema":"","angulo":"","porque":"","forca":1}]}
- "tema": assunto curto. "angulo": como o post deve abordar, em 1 frase curta. "porque": por que tem ligação com o projeto, em 1 frase curta. "forca": 1 a 5.
- Seja breve: no máximo 25 oportunidades no total. Se um projeto não tiver nada relevante, não escreva nada para ele.`;
}

/**
 * Lê a lista da IA mesmo quando a resposta vem cortada no meio (limite de tamanho), com cercas
 * de código ou texto em volta: aproveita cada item completo que tiver "sinalId".
 * Devolve null quando não há lista nenhuma reconhecível.
 */
export function extrairListaIA(texto: string): any[] | null {
  const bruto = String(texto || '').replace(/```(?:json)?/gi, '').trim();
  try {
    const j = JSON.parse(bruto);
    if (Array.isArray(j?.oportunidades)) return j.oportunidades;
    if (Array.isArray(j)) return j;
  } catch { /* cai para o modo tolerante */ }
  const inicio = bruto.indexOf('{');
  const fim = bruto.lastIndexOf('}');
  if (inicio >= 0 && fim > inicio) {
    try {
      const j = JSON.parse(bruto.slice(inicio, fim + 1));
      if (Array.isArray(j?.oportunidades)) return j.oportunidades;
    } catch { /* segue */ }
  }
  if (!/"oportunidades"|"sinalId"/.test(bruto)) return null;
  const itens: any[] = [];
  for (const m of bruto.match(/\{[^{}]*"sinalId"[^{}]*\}/g) || []) {
    try { itens.push(JSON.parse(m)); } catch { /* item cortado: ignora */ }
  }
  return itens;
}

/** Aceita só o que aponta para sinal e projeto reais; o resto da resposta da IA é descartado. */
export function validarRespostaIA(texto: string, sinais: Sinal[], projetos: ProjetoRadar[]): Oportunidade[] {
  const lista = extrairListaIA(texto) || [];
  const porSinal = new Map(sinais.map((s) => [s.id, s]));
  const ids = new Set(projetos.map((p) => p.id));
  const out: Oportunidade[] = [];
  for (const o of lista) {
    const s = porSinal.get(String(o?.sinalId || ''));
    const projectId = String(o?.projectId || '');
    if (!s || !ids.has(projectId)) continue;
    if (s.projectId && s.projectId !== projectId) continue;
    const tema = String(o?.tema || s.texto).trim().slice(0, 120);
    const angulo = String(o?.angulo || '').trim().slice(0, 240);
    if (!tema || !angulo) continue;
    out.push({
      projectId, tema, angulo,
      porque: String(o?.porque || '').trim().slice(0, 240),
      forca: Math.min(5, Math.max(1, Math.round(Number(o?.forca) || 3))),
      sinalId: s.id, fonte: s.fonte, detalhe: s.detalhe, url: s.url, metodo: 'ia'
    });
  }
  return limitarPorProjeto(out);
}

/** Texto que entra no pedido à IA ao criar o post. Vazio quando o projeto não tem oportunidade. */
export function blocoPromptRadar(ops: Oportunidade[] | undefined | null): string {
  const lista = (ops || []).slice(0, 2);
  if (!lista.length) return '';
  const linhas = lista.map((o) => `- ${o.tema}: ${o.angulo} (fonte: ${FONTE_NOME[o.fonte]}, ${o.detalhe})`);
  return `\n\nASSUNTOS EM ALTA AGORA LIGADOS A ESTE PROJETO (radar de tendências de hoje):\n${linhas.join('\n')}\nUse um deles como gancho do post se combinar com o objetivo. Não invente notícias, números ou detalhes que não estão aqui.`;
}

/** Tema do Autopilot: a oportunidade mais forte, ou o tema padrão. */
export function temaDoAutopilot(ops: Oportunidade[] | undefined | null, padrao: string): string {
  const top = [...(ops || [])].sort((a, b) => b.forca - a.forca)[0];
  return top ? `${top.tema} — ${top.angulo}` : padrao;
}

export function dataBrasilia(nowMs: number): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
  return p;
}

export function horaBrasiliaRadar(nowMs: number): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' }).format(new Date(nowMs)));
}
