/**
 * Qualidade do Blog (lógica pura, sem banco):
 * - assunto do texto (católico, tarot/oráculos, religiões afro, mobilidade, turismo, IA/marketing, paranormal);
 * - artigos relacionados só do mesmo assunto;
 * - artigo sobre o assunto de OUTRO projeto (ex.: o Portal escrevendo sobre app católico) passa a
 *   apontar para o projeto dono do assunto, inclusive trocando o link de app errado no texto;
 * - tema repetido (títulos quase iguais) não vira artigo novo;
 * - descrição cortada sempre em palavra inteira.
 *
 * Conservador: só troca o projeto quando existe UM único projeto daquele assunto e o projeto
 * original não é desse assunto. Na dúvida, não mexe.
 */

export type Assunto = 'catolico' | 'tarot_oraculos' | 'religioes_afro' | 'mobilidade' | 'turismo' | 'ia_marketing' | 'paranormal';

const PADROES: Record<Assunto, RegExp> = {
  catolico: /\b(catolic\w*|liturgia\w*|novena\w*|terco|rosario|missa\w*|biblia\w*|biblic\w*|evangelho\w*|padre\w*|santo do dia|santos|nossa senhora|igreja|catecismo|arcanjo\w*|sao miguel|padre pio)\b/g,
  tarot_oraculos: /\b(taro|tarot\w*|baralho\w*|cigan\w*|oracul\w*|tiragem\w*|arcanos?|runas?|vidente\w*|cartomant\w*|cipriano)\b/g,
  religioes_afro: /\b(exus?|pomba ?gira\w*|padilha|umbanda|quimbanda|orixa\w*|candomble|encruzilhad\w*|terreiro\w*|laroye)\b/g,
  mobilidade: /\b(motoboy\w*|frete\w*|caminh(ao|oes)|mudanca\w*|motorista\w*|corridas?|carreto\w*|entregador\w*|passageir\w*)\b/g,
  turismo: /\b(viage\w*|pousada\w*|hote(l|is)|turismo|turist\w*|roteiro\w*|hospedage\w*|passeio\w*|jericoacoara|destino\w*)\b/g,
  ia_marketing: /\b(inteligencia artificial|ia|chatgpt|gemini|marketing|seo|trafego|hotmart|afiliad\w*|criar sites?|landing page|automacao)\b/g,
  paranormal: /\b(fantasma\w*|paranormal\w*|psicofonia|evp|assombra\w*|espectr\w*|spirit box|caca ?fantasma)\b/g
};

export function normalizarTexto(s: string): string {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Assunto dominante do texto; null quando não há sinal ou há empate. */
export function assuntoDoTexto(texto: string): Assunto | null {
  const t = ` ${normalizarTexto(texto)} `;
  let melhor: Assunto | null = null;
  let max = 0;
  let empate = false;
  for (const [assunto, re] of Object.entries(PADROES) as Array<[Assunto, RegExp]>) {
    const n = (t.match(re) || []).length;
    if (n > max) { max = n; melhor = assunto; empate = false; } else if (n > 0 && n === max) empate = true;
  }
  return max > 0 && !empate ? melhor : null;
}

export interface ProjetoBlog { id: string; name: string; slug?: string; segment?: string; category?: string; keywords?: string[]; websiteUrl?: string; playStoreUrl?: string }

export function assuntoDoProjeto(p: ProjetoBlog): Assunto | null {
  return assuntoDoTexto([p.name, p.segment, p.category, ...(p.keywords || []).slice(0, 8)].join(' '));
}

/** Projeto dono do assunto: só quando existe exatamente um. */
export function donoDoAssunto(assunto: Assunto | null, projetos: ProjetoBlog[]): ProjetoBlog | null {
  if (!assunto) return null;
  const donos = projetos.filter((p) => assuntoDoProjeto(p) === assunto);
  return donos.length === 1 ? donos[0] : null;
}

interface ArtigoLike {
  title?: string; primaryKeyword?: string; relatedProjectId?: string; relatedProjectName?: string;
  relatedProjectUrl?: string; relatedPlayStoreUrl?: string; hasApp?: boolean;
  introduction?: string; conclusion?: string; callToAction?: string;
  sections?: Array<{ h2?: string; content?: string; h3s?: Array<{ h3?: string; content?: string }> }>;
  faqSection?: Array<{ question?: string; answer?: string }>;
  internalLinks?: Array<{ label?: string; url?: string }>;
  [k: string]: any;
}

function trocarEmTexto(texto: string | undefined, de: string, para: string): string | undefined {
  if (!texto || !de || de === para) return texto;
  return texto.split(de).join(para);
}

/**
 * Corrige o artigo para exibição (não grava no banco):
 * 1) se o assunto é de outro projeto (único dono), aponta para ele e troca o link de app errado;
 * 2) remove artigos relacionados de outro assunto.
 */
export function corrigirArtigoParaExibicao<T extends ArtigoLike>(artigo: T, projetos: ProjetoBlog[]): T {
  const assunto = assuntoDoTexto(`${artigo.title || ''} ${artigo.primaryKeyword || ''}`);
  const proprio = projetos.find((p) => p.id === artigo.relatedProjectId);
  let out: T = { ...artigo };

  const dono = donoDoAssunto(assunto, projetos);
  if (dono && proprio && dono.id !== proprio.id && assuntoDoProjeto(proprio) !== assunto) {
    const appErrado = String(artigo.relatedPlayStoreUrl || proprio.playStoreUrl || '');
    const appCerto = String(dono.playStoreUrl || dono.websiteUrl || '');
    const t = (s?: string) => trocarEmTexto(s, appErrado, appCerto);
    out = {
      ...out,
      relatedProjectId: dono.id,
      relatedProjectName: dono.name,
      relatedProjectUrl: dono.websiteUrl || out.relatedProjectUrl,
      relatedPlayStoreUrl: dono.playStoreUrl || undefined,
      hasApp: Boolean(dono.playStoreUrl),
      introduction: t(out.introduction),
      conclusion: t(out.conclusion),
      callToAction: t(out.callToAction),
      sections: (out.sections || []).map((s) => ({ ...s, content: t(s.content), h3s: (s.h3s || []).map((h) => ({ ...h, content: t(h.content) })) })),
      faqSection: (out.faqSection || []).map((f) => ({ ...f, answer: t(f.answer) })),
      internalLinks: [
        ...(dono.slug ? [{ label: `Conheça ${dono.name} na Vitrine Portal Vip Brasil`, url: `/vitrine/${dono.slug}` }] : []),
        ...(dono.websiteUrl ? [{ label: `Acesse o site oficial de ${dono.name}`, url: dono.websiteUrl }] : []),
        ...(out.internalLinks || []).filter((l) => String(l?.url || '').startsWith('/blog/'))
      ],
      projetoCorrigidoDe: proprio.id
    };
  }

  if (assunto) {
    out = {
      ...out,
      internalLinks: (out.internalLinks || []).filter((l) => {
        if (!String(l?.url || '').startsWith('/blog/')) return true;
        const a = assuntoDoTexto(String(l?.label || ''));
        return a === null || a === assunto;
      })
    };
  }
  return out;
}

const VAZIAS = new Set(['como', 'para', 'qual', 'quais', 'guia', 'completo', 'pratico', 'passo', 'online', 'gratis', 'melhor', 'melhores', 'voce', 'sobre', 'entenda', 'saiba', 'descubra', 'funciona', 'onde', 'quando', 'porque', 'pelo', 'pela', 'seus', 'suas', 'mais', 'sem', 'com', 'dos', 'das', 'que', 'uma', 'meu', 'minha']);

function palavras(s: string): Set<string> {
  return new Set(normalizarTexto(s).split(' ').map((w) => w.replace(/s$/, '')).filter((w) => w.length >= 3 && !VAZIAS.has(w)));
}

/** Semelhança entre títulos (0 a 1), pelas palavras de conteúdo. */
export function semelhanca(a: string, b: string): number {
  const A = palavras(a);
  const B = palavras(b);
  if (!A.size || !B.size) return 0;
  let comum = 0;
  for (const w of A) if (B.has(w)) comum += 1;
  return comum / Math.min(A.size, B.size);
}

export const LIMITE_REPETIDO = 0.75;

/** Tema já coberto: título muito parecido ou mesma palavra-chave principal. */
export function temaRepetido(tema: { topic: string; primaryKeyword?: string }, passados: Array<{ title: string; primaryKeyword?: string }>): boolean {
  const kw = normalizarTexto(tema.primaryKeyword || '');
  return passados.some((p) =>
    semelhanca(tema.topic, p.title) >= LIMITE_REPETIDO ||
    (kw.length >= 6 && normalizarTexto(p.primaryKeyword || '') === kw)
  );
}

/** Corta em palavra inteira, com reticências, sem passar do limite. */
export function cortarEmPalavra(texto: string, max = 160): string {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const corte = t.slice(0, max - 1);
  const ultimoEspaco = corte.lastIndexOf(' ');
  return `${(ultimoEspaco > max * 0.6 ? corte.slice(0, ultimoEspaco) : corte).replace(/[\s,;:.\-–]+$/, '')}…`;
}
