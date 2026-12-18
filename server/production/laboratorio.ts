/**
 * Laboratório A/B (parte que fala com o banco).
 *
 * - `reservarBraco`: chamado ao gerar o post automático (divulgação diária e Autopilot).
 *   Começa o teste do projeto se não houver, escolhe o lado (A/B alternando) e devolve a instrução
 *   que vai no pedido à IA + a etiqueta que fica no conteúdo.
 * - `avaliarLaboratorios`: chamado pelo Aprendizado depois de ler os resultados.
 *   Conclui o teste quando há dados; o vencedor vira regra do projeto e um novo teste começa.
 * - As regras provadas entram sozinhas em todo post do projeto (via bloco do Aprendizado).
 *
 * Não chama IA (custo zero): a instrução vai no mesmo pedido que já era feito.
 */
import { COLLECTIONS, firestore, nowIso } from './store.js';
import type { ItemMedido } from './socialLearningCore.js';
import {
  type Braco, type Experimento, type RegraProvada,
  avaliarExperimento, blocoRegras, blocoTeste, escolherProximaHipotese, hipotesePorChave, proximoBraco
} from './laboratorioCore.js';

export interface Reserva {
  experimentoId: string;
  hipotese: string;
  braco: Braco;
  bloco: string;
  etiqueta: { experimentoId: string; hipotese: string; braco: Braco };
}

function novoExperimento(historico: any[], nowMs: number): Experimento {
  const h = escolherProximaHipotese(historico, nowMs);
  return { id: `lab_${nowMs.toString(36)}_${h.chave}`, hipotese: h.chave, nome: h.nome, iniciadoEm: new Date(nowMs).toISOString(), reservados: { A: 0, B: 0 } };
}

/** Nunca derruba a geração do post: em erro devolve null (post sai sem teste). */
export async function reservarBraco(projectId: string | undefined | null, nowMs = Date.now()): Promise<Reserva | null> {
  const id = String(projectId || '').trim();
  if (!id) return null;
  try {
    const db = firestore();
    const ref = db.collection(COLLECTIONS.labExperiments).doc(id);
    const snap = await ref.get();
    const doc: any = snap?.exists ? snap.data() : {};
    const historico = Array.isArray(doc?.historico) ? doc.historico : [];
    const atual: Experimento = doc?.atual && hipotesePorChave(doc.atual.hipotese) ? doc.atual : novoExperimento(historico, nowMs);
    const braco = proximoBraco(atual);
    atual.reservados = { A: Number(atual.reservados?.A || 0), B: Number(atual.reservados?.B || 0) };
    atual.reservados[braco] += 1;
    await ref.set({ projectId: id, atual, historico, regras: Array.isArray(doc?.regras) ? doc.regras : [], atualizadoEm: nowIso() }, { merge: true });
    const hip = hipotesePorChave(atual.hipotese)!;
    return {
      experimentoId: atual.id, hipotese: atual.hipotese, braco,
      bloco: blocoTeste(hip, braco),
      etiqueta: { experimentoId: atual.id, hipotese: atual.hipotese, braco }
    };
  } catch {
    return null;
  }
}

/** Avalia o teste de cada projeto com os itens medidos pelo Aprendizado. */
export async function avaliarLaboratorios(itensPorProjeto: Map<string, ItemMedido[]>, nowMs = Date.now()): Promise<number> {
  const db = firestore();
  let concluidos = 0;
  for (const [projectId, itens] of itensPorProjeto) {
    try {
      const ref = db.collection(COLLECTIONS.labExperiments).doc(projectId);
      const snap = await ref.get();
      if (!snap?.exists) continue;
      const doc: any = snap.data();
      const atual: Experimento | null = doc?.atual || null;
      if (!atual) continue;
      const r = avaliarExperimento(atual, itens, nowMs);
      if (r.status === 'rodando') {
        await ref.set({ andamento: r, atualizadoEm: nowIso() }, { merge: true });
        continue;
      }
      const hip = hipotesePorChave(atual.hipotese);
      const historico: any[] = Array.isArray(doc.historico) ? doc.historico : [];
      historico.unshift({ ...atual, hipotese: atual.hipotese, concluidoEm: new Date(nowMs).toISOString(), resultado: r });
      let regras: RegraProvada[] = (Array.isArray(doc.regras) ? doc.regras : []).filter((x: RegraProvada) => x.hipotese !== atual.hipotese);
      if (r.status === 'vencedor' && r.vencedor && hip) {
        regras = [{ hipotese: atual.hipotese, braco: r.vencedor, texto: r.texto, instrucao: hip[r.vencedor].instrucao, desde: new Date(nowMs).toISOString(), fator: r.fator || 0 }, ...regras];
      }
      // Próximo teste começa sozinho no próximo post (reservarBraco cria quando atual = null).
      await ref.set({ atual: null, andamento: null, historico: historico.slice(0, 20), regras: regras.slice(0, 10), atualizadoEm: nowIso() }, { merge: true });
      concluidos += 1;
    } catch {
      /* um projeto com erro não impede os outros */
    }
  }
  if (concluidos) cacheRegras.clear();
  return concluidos;
}

const cacheRegras = new Map<string, { em: number; texto: string }>();
const CACHE_MS = 10 * 60 * 1000;

export function limparCacheLaboratorioParaTestes(): void { cacheRegras.clear(); }

/** Regras provadas do projeto, para o pedido à IA. Em erro devolve ''. */
export async function carregarBlocoRegrasLaboratorio(projectId: string | undefined | null): Promise<string> {
  const id = String(projectId || '').trim();
  if (!id) return '';
  const hit = cacheRegras.get(id);
  if (hit && Date.now() - hit.em < CACHE_MS) return hit.texto;
  try {
    const snap = await firestore().collection(COLLECTIONS.labExperiments).doc(id).get();
    const texto = snap?.exists ? blocoRegras((snap.data() as any)?.regras) : '';
    cacheRegras.set(id, { em: Date.now(), texto });
    return texto;
  } catch {
    return '';
  }
}

export async function painelLaboratorio(): Promise<{ projetos: any[] }> {
  const snap = await firestore().collection(COLLECTIONS.labExperiments).limit(50).get();
  return {
    projetos: snap.docs.map((d: any) => {
      const x = d.data() || {};
      const hip = x.atual ? hipotesePorChave(x.atual.hipotese) : null;
      return {
        id: d.id,
        atual: x.atual ? { ...x.atual, A: hip?.A.rotulo, B: hip?.B.rotulo } : null,
        andamento: x.andamento || null,
        historico: Array.isArray(x.historico) ? x.historico.slice(0, 10) : [],
        regras: Array.isArray(x.regras) ? x.regras : []
      };
    })
  };
}
