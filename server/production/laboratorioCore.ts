/**
 * Laboratório A/B (lógica pura).
 *
 * Um teste por projeto de cada vez. Cada teste compara UMA característica do post
 * (ex.: título com pergunta × sem pergunta). Os próximos posts do projeto alternam entre
 * a versão A e a versão B, nas mesmas condições (mesmo projeto, mesmo tipo de post, mesmas redes).
 * Depois de medidos, o vencedor vira regra e a IA passa a usar sozinha.
 *
 * Rigor: o lado de cada post é conferido no texto publicado (se a IA não obedeceu, conta o que
 * realmente saiu); só conclui com 3 posts medidos de cada lado, publicados há 48 h ou mais;
 * diferença menor que 1,3x é empate (não vira regra).
 */
import { DIVISOES, notasRelativas, type ItemMedido } from './socialLearningCore.js';

export type Braco = 'A' | 'B';

export interface Hipotese {
  chave: string;
  nome: string;
  A: { rotulo: string; instrucao: string };
  B: { rotulo: string; instrucao: string };
}

/** As hipóteses usam os mesmos detectores do Aprendizado: A = característica presente, B = ausente. */
export const HIPOTESES: Hipotese[] = DIVISOES.filter((d) => d.chave !== 'formato_video').map((d) => ({
  chave: d.chave,
  nome: `${d.sim.texto} × ${d.nao.texto}`,
  A: { rotulo: d.sim.texto, instrucao: d.sim.instrucao },
  B: { rotulo: d.nao.texto, instrucao: d.nao.instrucao }
}));

export const MIN_POR_BRACO = 3;
export const ESPERA_MEDICAO_MS = 48 * 60 * 60 * 1000;
export const DURACAO_MAXIMA_MS = 21 * 24 * 60 * 60 * 1000;
export const REPETIR_HIPOTESE_DEPOIS_MS = 60 * 24 * 60 * 60 * 1000;
export const FATOR_VITORIA = 1.3;

export interface Experimento {
  id: string;
  hipotese: string;
  nome: string;
  iniciadoEm: string;
  reservados: { A: number; B: number };
}

export interface ResultadoExperimento {
  status: 'rodando' | 'vencedor' | 'empate' | 'sem_interacao' | 'inconclusivo';
  vencedor?: Braco;
  fator?: number;
  medidos: { A: number; B: number };
  texto: string;
}

export function hipotesePorChave(chave: string): Hipotese | undefined {
  return HIPOTESES.find((h) => h.chave === chave);
}

/** Próxima hipótese: a primeira que nunca foi testada, ou cujo último teste tem mais de 60 dias. */
export function escolherProximaHipotese(historico: Array<{ hipotese: string; concluidoEm: string }>, nowMs: number): Hipotese {
  const ultimo = new Map<string, number>();
  for (const h of historico || []) {
    const t = Date.parse(h.concluidoEm);
    if (Number.isFinite(t)) ultimo.set(h.hipotese, Math.max(ultimo.get(h.hipotese) || 0, t));
  }
  const livre = HIPOTESES.find((h) => !ultimo.has(h.chave) || nowMs - (ultimo.get(h.chave) || 0) > REPETIR_HIPOTESE_DEPOIS_MS);
  if (livre) return livre;
  // Todas testadas recentemente: repete a mais antiga.
  return [...HIPOTESES].sort((a, b) => (ultimo.get(a.chave) || 0) - (ultimo.get(b.chave) || 0))[0];
}

/** Alterna: o lado com menos posts reservados; empate → A. */
export function proximoBraco(exp: Pick<Experimento, 'reservados'>): Braco {
  return (exp.reservados?.B || 0) < (exp.reservados?.A || 0) ? 'B' : 'A';
}

export function blocoTeste(hipotese: Hipotese, braco: Braco): string {
  const lado = hipotese[braco];
  return `\n\nTESTE A/B EM ANDAMENTO (laboratório do Portal; esta regra tem prioridade sobre as orientações acima):\n- Versão ${braco}: ${lado.instrucao}\nSiga esta instrução à risca; o resultado será medido nas redes.`;
}

/** Lado real do post, conferido no texto publicado. */
export function ladoReal(hipotese: string, item: ItemMedido): Braco | null {
  const d = DIVISOES.find((x) => x.chave === hipotese);
  if (!d) return null;
  const g = d.grupo(item);
  return g === null ? null : g ? 'A' : 'B';
}

const media = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const fmt = (n: number) => n.toFixed(1).replace('.', ',');

export function avaliarExperimento(exp: Experimento, itens: ItemMedido[], nowMs: number): ResultadoExperimento {
  const hip = hipotesePorChave(exp.hipotese);
  const doTeste = itens.filter((i) => i.laboratorio?.experimentoId === exp.id);
  const maduros = doTeste.filter((i) => {
    const t = Date.parse(i.publicadoEm);
    return Number.isFinite(t) && nowMs - t >= ESPERA_MEDICAO_MS;
  });
  // Nota relativa dentro de cada rede, como no Aprendizado.
  const notas = notasRelativas(maduros);
  const lados: Record<Braco, number[]> = { A: [], B: [] };
  for (const i of maduros) {
    const lado = ladoReal(exp.hipotese, i);
    if (lado) lados[lado].push(notas.get(i) || 0);
  }
  const medidos = { A: lados.A.length, B: lados.B.length };
  const idade = nowMs - Date.parse(exp.iniciadoEm);
  const nomeA = hip?.A.rotulo || 'Versão A';
  const nomeB = hip?.B.rotulo || 'Versão B';

  if (medidos.A < MIN_POR_BRACO || medidos.B < MIN_POR_BRACO) {
    if (Number.isFinite(idade) && idade > DURACAO_MAXIMA_MS) {
      return { status: 'inconclusivo', medidos, texto: `Depois de 21 dias não houve posts medidos suficientes (${medidos.A} × ${medidos.B}; precisa de ${MIN_POR_BRACO} de cada lado).` };
    }
    return { status: 'rodando', medidos, texto: `Medindo: ${medidos.A} de ${MIN_POR_BRACO} posts da versão A e ${medidos.B} de ${MIN_POR_BRACO} da versão B (cada post conta 48 h depois de publicado).` };
  }
  const mA = media(lados.A);
  const mB = media(lados.B);
  const brutoA = maduros.filter((i) => ladoReal(exp.hipotese, i) === 'A').reduce((s, i) => s + i.metricas.curtidas + i.metricas.comentarios + i.metricas.compartilhamentos + (i.metricas.visualizacoes || 0), 0);
  const brutoB = maduros.filter((i) => ladoReal(exp.hipotese, i) === 'B').reduce((s, i) => s + i.metricas.curtidas + i.metricas.comentarios + i.metricas.compartilhamentos + (i.metricas.visualizacoes || 0), 0);
  if (brutoA === 0 && brutoB === 0) {
    return { status: 'sem_interacao', medidos, texto: 'Os dois lados tiveram 0 interação: não há como saber qual é melhor. O problema é alcance, não o formato do post.' };
  }
  const vence: Braco = mA >= mB ? 'A' : 'B';
  const maior = Math.max(mA, mB);
  const menor = Math.min(mA, mB);
  const fator = menor > 0 ? maior / menor : 99;
  if (fator < FATOR_VITORIA) {
    return { status: 'empate', medidos, fator: Number(fator.toFixed(2)), texto: `Empate técnico: diferença de só ${fmt(fator)}x entre "${nomeA}" e "${nomeB}" (${medidos.A} × ${medidos.B} posts). Nada muda.` };
  }
  const nomeV = vence === 'A' ? nomeA : nomeB;
  return {
    status: 'vencedor', vencedor: vence, medidos, fator: Number(Math.min(fator, 99).toFixed(2)),
    texto: `"${nomeV}" venceu com ${fmt(Math.min(fator, 99))}x mais interação (${medidos.A} posts da versão A × ${medidos.B} da versão B).`
  };
}

export interface RegraProvada { hipotese: string; braco: Braco; texto: string; instrucao: string; desde: string; fator: number }

export function blocoRegras(regras: RegraProvada[] | undefined | null): string {
  const lista = (regras || []).slice(0, 6);
  if (!lista.length) return '';
  return `\n\nREGRAS PROVADAS EM TESTE A/B NESTE PROJETO (aplique sempre):\n${lista.map((r) => `- ${r.instrucao} (resultado: ${r.texto})`).join('\n')}`;
}
