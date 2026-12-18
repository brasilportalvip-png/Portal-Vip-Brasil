/**
 * Aprendizado com resultados reais das redes (lógica pura, sem banco e sem rede).
 *
 * O Portal publica nas redes; aqui transformamos os números que as APIs oficiais devolvem
 * (curtidas, comentários, compartilhamentos, visualizações) em lições com evidência,
 * que a IA usa sozinha nos próximos posts. Nada de "segredo do algoritmo": só comparação
 * entre os próprios posts, com mínimo de amostras para não transformar coincidência em regra.
 */

export type RedeMedida = 'facebook' | 'instagram' | 'youtube';
export const REDES_MEDIDAS: readonly RedeMedida[] = ['facebook', 'instagram', 'youtube'] as const;

export interface Metricas {
  curtidas: number;
  comentarios: number;
  compartilhamentos: number;
  /** null quando a rede não informa visualizações para esse tipo de post/permissão. */
  visualizacoes: number | null;
}

export type Formato = 'video' | 'imagem' | 'texto';

export interface ItemMedido {
  postId: string;
  projectId: string;
  rede: RedeMedida;
  titulo: string;
  inicio: string;
  hashtags: number;
  formato: Formato;
  publicadoEm: string;
  metricas: Metricas;
  /** Teste A/B em que o post entrou (laboratório), quando houver. */
  laboratorio?: { experimentoId: string; hipotese: string; braco: 'A' | 'B' } | null;
}

export interface Licao {
  chave: string;
  /** Frase para o painel, com a evidência. */
  texto: string;
  /** Instrução que vai para a IA. */
  instrucao: string;
  fator: number;
  aFavor: number;
  contra: number;
}

export interface Aprendizado {
  status: 'aprendendo' | 'pronto';
  amostras: number;
  minimo: number;
  licoes: Licao[];
  melhores: Array<{ titulo: string; inicio: string; rede: RedeMedida; formato: Formato; pontos: number }>;
  porRede: Record<string, { posts: number; curtidas: number; comentarios: number; compartilhamentos: number; visualizacoes: number }>;
}

export const MINIMO_AMOSTRAS = 6;
export const MINIMO_POR_GRUPO = 3;
export const FATOR_MINIMO = 1.3;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};

/** Facebook: post do feed (reactions/comments/shares) ou vídeo (likes/comments). */
export function lerMetricasFacebook(json: any): Metricas {
  const curtidas = num(json?.reactions?.summary?.total_count ?? json?.likes?.summary?.total_count);
  return {
    curtidas,
    comentarios: num(json?.comments?.summary?.total_count),
    compartilhamentos: num(json?.shares?.count),
    visualizacoes: null
  };
}

/** Instagram: campos básicos da mídia (permissão instagram_basic, que o Portal já pede). */
export function lerMetricasInstagram(json: any): Metricas {
  return {
    curtidas: num(json?.like_count),
    comentarios: num(json?.comments_count),
    compartilhamentos: 0,
    visualizacoes: null
  };
}

/** YouTube Data API: videos.list?part=statistics. */
export function lerMetricasYoutube(json: any): Metricas | null {
  const stats = Array.isArray(json?.items) && json.items[0]?.statistics;
  if (!stats) return null;
  return {
    curtidas: num(stats.likeCount),
    comentarios: num(stats.commentCount),
    compartilhamentos: 0,
    visualizacoes: num(stats.viewCount)
  };
}

/** Uma nota única de interação: comentário vale mais que curtida, compartilhar vale mais ainda. */
export function pontuacao(m: Metricas): number {
  return m.curtidas + 2 * m.comentarios + 3 * m.compartilhamentos + (m.visualizacoes || 0) / 50;
}

export function horaBrasilia(iso: string): number | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const h = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' }).format(new Date(t));
  const n = Number(h);
  return Number.isFinite(n) ? n : null;
}

const EMOJI = /\p{Extended_Pictographic}/u;

export interface Divisao {
  chave: string;
  grupo: (item: ItemMedido) => boolean | null;
  sim: { texto: string; instrucao: string };
  nao: { texto: string; instrucao: string };
}

function periodo(item: ItemMedido): 'manha' | 'tarde' | 'noite' | null {
  const h = horaBrasilia(item.publicadoEm);
  if (h === null) return null;
  if (h >= 6 && h < 12) return 'manha';
  if (h >= 12 && h < 18) return 'tarde';
  if (h >= 18) return 'noite';
  return null;
}

export const DIVISOES: Divisao[] = [
  {
    chave: 'titulo_pergunta',
    grupo: (i) => i.titulo.includes('?'),
    sim: { texto: 'Títulos em forma de pergunta', instrucao: 'Escreva o título (headline) em forma de pergunta direta ao leitor.' },
    nao: { texto: 'Títulos afirmativos (sem pergunta)', instrucao: 'Escreva o título (headline) como afirmação direta, sem pergunta.' }
  },
  {
    chave: 'titulo_curto',
    grupo: (i) => (i.titulo.trim() ? i.titulo.trim().length <= 60 : null),
    sim: { texto: 'Títulos curtos (até 60 letras)', instrucao: 'Mantenha o título com no máximo 60 caracteres.' },
    nao: { texto: 'Títulos mais longos (acima de 60 letras)', instrucao: 'Use títulos mais completos, entre 60 e 100 caracteres.' }
  },
  {
    chave: 'titulo_numero',
    grupo: (i) => /\d/.test(i.titulo),
    sim: { texto: 'Títulos com número', instrucao: 'Inclua um número concreto no título (ex.: "3 sinais", "5 passos").' },
    nao: { texto: 'Títulos sem número', instrucao: 'Evite números no título.' }
  },
  {
    chave: 'titulo_emoji',
    grupo: (i) => EMOJI.test(i.titulo),
    sim: { texto: 'Títulos com emoji', instrucao: 'Comece o título com um emoji coerente com o tema.' },
    nao: { texto: 'Títulos sem emoji', instrucao: 'Não use emoji no título.' }
  },
  {
    chave: 'poucas_hashtags',
    grupo: (i) => i.hashtags <= 5,
    sim: { texto: 'Posts com até 5 hashtags', instrucao: 'Use no máximo 5 hashtags, só as mais relevantes.' },
    nao: { texto: 'Posts com mais de 5 hashtags', instrucao: 'Use de 6 a 8 hashtags relevantes.' }
  },
  {
    chave: 'formato_video',
    grupo: (i) => (i.formato === 'texto' ? null : i.formato === 'video'),
    sim: { texto: 'Posts em vídeo', instrucao: 'Priorize roteiros pensados para vídeo curto vertical, com gancho nos 2 primeiros segundos.' },
    nao: { texto: 'Posts com imagem', instrucao: 'Priorize posts com imagem forte e legenda objetiva.' }
  }
];

const PERIODOS: Record<'manha' | 'tarde' | 'noite', string> = { manha: 'de manhã (6h–12h)', tarde: 'à tarde (12h–18h)', noite: 'à noite (18h–24h)' };

const media = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function mediana(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const fmtFator = (f: number) => f.toFixed(1).replace('.', ',');

/**
 * Nota relativa: cada rede tem escala própria (YouTube tem visualização, Facebook não),
 * então comparamos cada post com a mediana da própria rede.
 */
export function notasRelativas(itens: ItemMedido[]): Map<ItemMedido, number> {
  const porRede = new Map<string, number[]>();
  for (const i of itens) {
    const arr = porRede.get(i.rede) || [];
    arr.push(pontuacao(i.metricas));
    porRede.set(i.rede, arr);
  }
  const base = new Map<string, number>();
  for (const [rede, arr] of porRede) base.set(rede, mediana(arr) + 1);
  const out = new Map<ItemMedido, number>();
  for (const i of itens) out.set(i, pontuacao(i.metricas) / (base.get(i.rede) || 1));
  return out;
}

export function aprenderPadroes(itens: ItemMedido[], minimo = MINIMO_AMOSTRAS): Aprendizado {
  const porRede: Aprendizado['porRede'] = {};
  for (const i of itens) {
    const r = porRede[i.rede] || (porRede[i.rede] = { posts: 0, curtidas: 0, comentarios: 0, compartilhamentos: 0, visualizacoes: 0 });
    r.posts += 1;
    r.curtidas += i.metricas.curtidas;
    r.comentarios += i.metricas.comentarios;
    r.compartilhamentos += i.metricas.compartilhamentos;
    r.visualizacoes += i.metricas.visualizacoes || 0;
  }

  const notas = notasRelativas(itens);
  const melhores = [...itens]
    .filter((i) => pontuacao(i.metricas) > 0 && i.titulo.trim())
    .sort((a, b) => (notas.get(b) || 0) - (notas.get(a) || 0))
    .slice(0, 3)
    .map((i) => ({ titulo: i.titulo.slice(0, 140), inicio: i.inicio.slice(0, 200), rede: i.rede, formato: i.formato, pontos: Math.round(pontuacao(i.metricas)) }));

  if (itens.length < minimo) {
    return { status: 'aprendendo', amostras: itens.length, minimo, licoes: [], melhores, porRede };
  }

  const licoes: Licao[] = [];
  for (const d of DIVISOES) {
    const sim: number[] = [];
    const nao: number[] = [];
    for (const i of itens) {
      const g = d.grupo(i);
      if (g === null) continue;
      (g ? sim : nao).push(notas.get(i) || 0);
    }
    if (sim.length < MINIMO_POR_GRUPO || nao.length < MINIMO_POR_GRUPO) continue;
    const ms = media(sim);
    const mn = media(nao);
    if (ms <= 0 && mn <= 0) continue;
    const venceSim = ms >= mn;
    const fator = venceSim ? (mn > 0 ? ms / mn : Infinity) : (ms > 0 ? mn / ms : Infinity);
    if (fator < FATOR_MINIMO) continue;
    const lado = venceSim ? d.sim : d.nao;
    const fatorShow = Number.isFinite(fator) ? Math.min(fator, 99) : 99;
    const aFavor = venceSim ? sim.length : nao.length;
    const contra = venceSim ? nao.length : sim.length;
    licoes.push({
      chave: `${d.chave}:${venceSim ? 'sim' : 'nao'}`,
      texto: `${lado.texto} tiveram ${fmtFator(fatorShow)}x mais interação (${aFavor} posts contra ${contra}).`,
      instrucao: lado.instrucao,
      fator: Number(fatorShow.toFixed(2)),
      aFavor,
      contra
    });
  }

  // Melhor período do dia (só se o vencedor e o resto tiverem amostras suficientes).
  const grupos: Record<string, number[]> = { manha: [], tarde: [], noite: [] };
  for (const i of itens) {
    const p = periodo(i);
    if (p) grupos[p].push(notas.get(i) || 0);
  }
  const candidatos = (Object.keys(grupos) as Array<'manha' | 'tarde' | 'noite'>).filter((k) => grupos[k].length >= MINIMO_POR_GRUPO);
  if (candidatos.length >= 2) {
    const melhor = candidatos.sort((a, b) => media(grupos[b]) - media(grupos[a]))[0];
    const resto = candidatos.filter((k) => k !== melhor).flatMap((k) => grupos[k]);
    const mm = media(grupos[melhor]);
    const mr = media(resto);
    const fator = mr > 0 ? mm / mr : (mm > 0 ? Infinity : 0);
    if (fator >= FATOR_MINIMO) {
      const fatorShow = Number.isFinite(fator) ? Math.min(fator, 99) : 99;
      licoes.push({
        chave: `periodo:${melhor}`,
        texto: `Posts publicados ${PERIODOS[melhor]} tiveram ${fmtFator(fatorShow)}x mais interação (${grupos[melhor].length} posts contra ${resto.length}).`,
        instrucao: `O público deste projeto responde melhor ${PERIODOS[melhor]}: escreva pensando em quem lê nesse horário.`,
        fator: Number(fatorShow.toFixed(2)),
        aFavor: grupos[melhor].length,
        contra: resto.length
      });
    }
  }

  licoes.sort((a, b) => b.fator - a.fator);
  return { status: 'pronto', amostras: itens.length, minimo, licoes: licoes.slice(0, 6), melhores, porRede };
}

/** Texto que entra no pedido à IA. Vazio quando ainda não há nada provado. */
export function blocoPromptAprendizado(a: Pick<Aprendizado, 'licoes' | 'melhores' | 'amostras'> | null | undefined): string {
  if (!a) return '';
  const licoes = Array.isArray(a.licoes) ? a.licoes : [];
  const melhores = Array.isArray(a.melhores) ? a.melhores : [];
  if (!licoes.length && !melhores.length) return '';
  const partes: string[] = [`\n\nAPRENDIZADO COM RESULTADOS REAIS DESTE PROJETO (medidos nas redes oficiais, ${a.amostras} posts):`];
  for (const l of licoes) partes.push(`- ${l.instrucao} (evidência: ${l.texto})`);
  if (melhores.length) {
    partes.push('Posts que mais engajaram (inspire-se no estilo e no gancho; NÃO copie o texto):');
    melhores.forEach((m, idx) => partes.push(`${idx + 1}. "${m.titulo}"${m.inicio ? ` — ${m.inicio}` : ''}`));
  }
  partes.push('Essas orientações não autorizam inventar fatos, números, preços ou recursos do projeto.');
  return partes.join('\n');
}

export function diferencasLicoes(antigas: Licao[] | undefined, novas: Licao[]): { entrou: string[]; saiu: string[] } {
  const a = new Map((antigas || []).map((l) => [l.chave, l.texto]));
  const n = new Map(novas.map((l) => [l.chave, l.texto]));
  return {
    entrou: [...n.entries()].filter(([k]) => !a.has(k)).map(([, t]) => t),
    saiu: [...a.entries()].filter(([k]) => !n.has(k)).map(([, t]) => t)
  };
}

export function formatoDoConteudo(content: any): Formato {
  if (String(content?.videoUrl || '').trim()) return 'video';
  if (String(content?.imageUrl || '').trim()) return 'imagem';
  return 'texto';
}
