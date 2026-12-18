import test from 'node:test';
import assert from 'node:assert/strict';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import {
  HIPOTESES, avaliarExperimento, blocoRegras, escolherProximaHipotese, proximoBraco, type Experimento
} from '../server/production/laboratorioCore.js';
import type { ItemMedido } from '../server/production/socialLearningCore.js';
import { painelLaboratorio, reservarBraco, limparCacheLaboratorioParaTestes } from '../server/production/laboratorio.js';
import { carregarBlocoAprendizado, coletarEAprender, limparCacheAprendizadoParaTestes, setLearningFetchForTesting } from '../server/production/socialLearning.js';
import { updateMasterAutomationControl } from '../server/production/automationGate.js';

const AGORA = Date.parse('2026-12-28T15:00:00.000Z');
const EXP: Experimento = { id: 'lab_x_titulo_pergunta', hipotese: 'titulo_pergunta', nome: 'pergunta', iniciadoEm: '2026-12-18T15:00:00.000Z', reservados: { A: 3, B: 3 } };

let n = 0;
const item = (titulo: string, curtidas: number, braco: 'A' | 'B', diasAtras = 5): ItemMedido => ({
  postId: `p${++n}`, projectId: 'proj', rede: 'facebook', titulo, inicio: '', hashtags: 3, formato: 'imagem',
  publicadoEm: new Date(AGORA - diasAtras * 86_400_000).toISOString(),
  metricas: { curtidas, comentarios: 0, compartilhamentos: 0, visualizacoes: null },
  laboratorio: { experimentoId: EXP.id, hipotese: 'titulo_pergunta', braco }
});

test('Hipóteses: 5 testes de texto, cada um com instrução A e B', () => {
  assert.deepEqual(HIPOTESES.map((h) => h.chave), ['titulo_pergunta', 'titulo_curto', 'titulo_numero', 'titulo_emoji', 'poucas_hashtags']);
  for (const h of HIPOTESES) assert.ok(h.A.instrucao && h.B.instrucao && h.A.instrucao !== h.B.instrucao);
});

test('Alterna A e B e escolhe a próxima hipótese ainda não testada', () => {
  assert.equal(proximoBraco({ reservados: { A: 0, B: 0 } }), 'A');
  assert.equal(proximoBraco({ reservados: { A: 1, B: 0 } }), 'B');
  assert.equal(proximoBraco({ reservados: { A: 1, B: 1 } }), 'A');
  assert.equal(escolherProximaHipotese([], AGORA).chave, 'titulo_pergunta');
  const recente = new Date(AGORA - 5 * 86_400_000).toISOString();
  assert.equal(escolherProximaHipotese([{ hipotese: 'titulo_pergunta', concluidoEm: recente }], AGORA).chave, 'titulo_curto');
  const antigo = new Date(AGORA - 90 * 86_400_000).toISOString();
  assert.equal(escolherProximaHipotese([{ hipotese: 'titulo_pergunta', concluidoEm: antigo }], AGORA).chave, 'titulo_pergunta');
});

test('Vencedor só com 3 posts medidos de cada lado e diferença de 1,3x', () => {
  const itens = [
    item('Ele vai voltar?', 30, 'A'), item('Qual carta te representa?', 28, 'A'), item('Você sabia?', 35, 'A'),
    item('Tarot online', 6, 'B'), item('Baralho cigano', 8, 'B'), item('Oração do dia', 5, 'B')
  ];
  const r = avaliarExperimento(EXP, itens, AGORA);
  assert.equal(r.status, 'vencedor');
  assert.equal(r.vencedor, 'A');
  assert.match(r.texto, /Títulos em forma de pergunta" venceu com \d+,\dx mais interação \(3 posts da versão A × 3 da versão B\)/);
});

test('Conta o que realmente saiu: se a IA não obedeceu, o post vai para o lado certo', () => {
  // Marcado como A (pergunta), mas o título publicado não tem "?" → conta como B.
  const itens = [item('Ele vai voltar?', 30, 'A'), item('Qual carta?', 30, 'A'), item('Sem pergunta', 30, 'A'), item('Oração', 5, 'B'), item('Tarot', 5, 'B')];
  const r = avaliarExperimento(EXP, itens, AGORA);
  assert.deepEqual(r.medidos, { A: 2, B: 3 });
  assert.equal(r.status, 'rodando');
});

test('Posts com menos de 48 h não contam; empate e zero interação não viram regra', () => {
  const novos = [item('A?', 30, 'A', 1), item('B?', 30, 'A', 1), item('C?', 30, 'A', 1), item('D', 5, 'B', 1), item('E', 5, 'B', 1), item('F', 5, 'B', 1)];
  assert.equal(avaliarExperimento(EXP, novos, AGORA).status, 'rodando');
  const empate = [item('A?', 10, 'A'), item('B?', 11, 'A'), item('C?', 10, 'A'), item('D', 10, 'B'), item('E', 10, 'B'), item('F', 11, 'B')];
  assert.equal(avaliarExperimento(EXP, empate, AGORA).status, 'empate');
  const zero = [item('A?', 0, 'A'), item('B?', 0, 'A'), item('C?', 0, 'A'), item('D', 0, 'B'), item('E', 0, 'B'), item('F', 0, 'B')];
  const r = avaliarExperimento(EXP, zero, AGORA);
  assert.equal(r.status, 'sem_interacao');
  assert.match(r.texto, /alcance/);
  const velho = { ...EXP, iniciadoEm: new Date(AGORA - 30 * 86_400_000).toISOString() };
  assert.equal(avaliarExperimento(velho, [item('A?', 3, 'A')], AGORA).status, 'inconclusivo');
});

test('Regras provadas viram instrução para a IA', () => {
  assert.equal(blocoRegras([]), '');
  const b = blocoRegras([{ hipotese: 'titulo_pergunta', braco: 'A', texto: 'pergunta venceu 3x', instrucao: 'Escreva o título em forma de pergunta.', desde: '', fator: 3 }]);
  assert.match(b, /REGRAS PROVADAS EM TESTE A\/B/);
  assert.match(b, /Escreva o título em forma de pergunta\. \(resultado: pergunta venceu 3x\)/);
});

test('Reserva: cria o teste do projeto e alterna A, B, A', async () => {
  resetMemoryDb();
  const r1 = await reservarBraco('proj_x', AGORA);
  const r2 = await reservarBraco('proj_x', AGORA);
  const r3 = await reservarBraco('proj_x', AGORA);
  assert.deepEqual([r1!.braco, r2!.braco, r3!.braco], ['A', 'B', 'A']);
  assert.equal(r1!.experimentoId, r3!.experimentoId);
  assert.equal(r1!.hipotese, 'titulo_pergunta');
  assert.match(r1!.bloco, /TESTE A\/B EM ANDAMENTO/);
  assert.match(r1!.bloco, /Versão A: Escreva o título \(headline\) em forma de pergunta/);
  assert.match(r2!.bloco, /Versão B: Escreva o título \(headline\) como afirmação/);
  assert.equal(await reservarBraco('', AGORA), null);
  const painel = await painelLaboratorio();
  assert.equal(painel.projetos[0].atual.reservados.A, 2);
  assert.equal(painel.projetos[0].atual.reservados.B, 1);
});

test('Divulgação diária: o post gerado leva a etiqueta do teste A/B', async () => {
  resetMemoryDb();
  const { runDailyPortalMarketingCycle } = await import('../server/production/antiFallEngine.js');
  await updateMasterAutomationControl('test_user_admin', { globalEnabled: true, pauseAllExternalApis: false } as any);
  const r = await runDailyPortalMarketingCycle('test_user_admin');
  assert.ok(r.generatedCount >= 1, JSON.stringify(r).slice(0, 300));
  const itens = (await firestore().collection(COLLECTIONS.contentItems).get()).docs.map((d: any) => d.data());
  const comTeste = itens.filter((c: any) => c.metadata?.laboratorio?.experimentoId);
  assert.equal(comTeste.length, r.generatedCount);
  assert.ok(comTeste.every((c: any) => ['A', 'B'].includes(c.metadata.laboratorio.braco)));
});

test('Ciclo completo: posts medidos concluem o teste, o vencedor vira regra e o próximo teste começa', async () => {
  resetMemoryDb();
  limparCacheLaboratorioParaTestes();
  limparCacheAprendizadoParaTestes();
  const db = firestore();
  await db.collection(COLLECTIONS.socialConnections).doc('fb').set({ userId: 'o', companyId: 'proj_t', provider: 'facebook', status: 'connected', accessToken: 'tok', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  // 6 reservas reais (A,B,A,B,A,B) e os posts publicados há 3 dias.
  const titulos = ['Ele vai voltar?', 'Tarot online', 'Qual carta?', 'Baralho cigano', 'Você sabia?', 'Oração do dia'];
  for (let i = 0; i < 6; i++) {
    const res = (await reservarBraco('proj_t'))!;
    await db.collection(COLLECTIONS.contentItems).doc(`c${i}`).set({ headline: titulos[i], body: 'x', hashtags: [], imageUrl: 'i.jpg', metadata: { laboratorio: res.etiqueta } });
    await db.collection(COLLECTIONS.scheduledPosts).doc(`p${i}`).set({
      userId: 'o', companyId: 'proj_t', projectId: 'proj_t', contentItemId: `c${i}`, status: 'published',
      publishedAt: new Date(Date.now() - 3 * 86_400_000 - i * 60_000).toISOString(),
      publicationResults: [{ provider: 'facebook', success: true, externalId: `fb_${i}` }]
    });
  }
  setLearningFetchForTesting(async (url) => {
    const i = Number((url.match(/fb_(\d)/) || [])[1]);
    const curtidas = i % 2 === 0 ? 40 : 4; // pares = versão A (pergunta)
    return new Response(JSON.stringify({ reactions: { summary: { total_count: curtidas } } }), { status: 200 });
  });
  try {
    const r = await coletarEAprender({ budgetMs: 60_000, force: true });
    assert.equal(r.testesConcluidos, 1, JSON.stringify(r));
    const lab = (await db.collection(COLLECTIONS.labExperiments).doc('proj_t').get()).data();
    assert.equal(lab.atual, null);
    assert.equal(lab.historico[0].resultado.status, 'vencedor');
    assert.equal(lab.regras[0].hipotese, 'titulo_pergunta');
    assert.equal(lab.regras[0].braco, 'A');
    // A regra entra sozinha no pedido à IA do projeto.
    limparCacheAprendizadoParaTestes();
    limparCacheLaboratorioParaTestes();
    assert.match(await carregarBlocoAprendizado('proj_t'), /REGRAS PROVADAS EM TESTE A\/B[\s\S]*forma de pergunta/);
    // O próximo post começa o próximo teste (outra hipótese).
    const prox = (await reservarBraco('proj_t'))!;
    assert.equal(prox.hipotese, 'titulo_curto');
  } finally {
    setLearningFetchForTesting(null);
  }
});
