import test from 'node:test';
import assert from 'node:assert/strict';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import {
  aprenderPadroes, blocoPromptAprendizado, diferencasLicoes, formatoDoConteudo, lerMetricasFacebook,
  lerMetricasInstagram, lerMetricasYoutube, pontuacao, type ItemMedido
} from '../server/production/socialLearningCore.js';
import {
  carregarBlocoAprendizado, coletarEAprender, limparCacheAprendizadoParaTestes, painelAprendizado, setLearningFetchForTesting
} from '../server/production/socialLearning.js';
import { generatePost } from '../server/production/ai.js';
import { updateMasterAutomationControl } from '../server/production/automationGate.js';
import { listAllPortalProjectsFromDb, seedPortalProjectsIfEmpty } from '../server/production/almaPortfolio.js';

const item = (p: Partial<ItemMedido> & { curtidas: number }): ItemMedido => ({
  postId: Math.random().toString(36).slice(2), projectId: 'proj_x', rede: p.rede || 'facebook',
  titulo: p.titulo ?? 'Título', inicio: p.inicio ?? 'Início do post', hashtags: p.hashtags ?? 4,
  formato: p.formato || 'imagem', publicadoEm: p.publicadoEm || '2026-12-10T13:00:00.000Z',
  metricas: { curtidas: p.curtidas, comentarios: 0, compartilhamentos: 0, visualizacoes: null }
});

test('Leitura das APIs oficiais: Facebook, Instagram e YouTube viram os mesmos números', () => {
  assert.deepEqual(lerMetricasFacebook({ reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 3 } }, shares: { count: 2 } }),
    { curtidas: 12, comentarios: 3, compartilhamentos: 2, visualizacoes: null });
  assert.deepEqual(lerMetricasFacebook({ likes: { summary: { total_count: 5 } }, comments: { summary: { total_count: 1 } } }),
    { curtidas: 5, comentarios: 1, compartilhamentos: 0, visualizacoes: null });
  assert.deepEqual(lerMetricasInstagram({ like_count: 40, comments_count: 7 }), { curtidas: 40, comentarios: 7, compartilhamentos: 0, visualizacoes: null });
  assert.deepEqual(lerMetricasYoutube({ items: [{ statistics: { viewCount: '1500', likeCount: '30', commentCount: '4' } }] }),
    { curtidas: 30, comentarios: 4, compartilhamentos: 0, visualizacoes: 1500 });
  assert.equal(lerMetricasYoutube({ items: [] }), null);
  // Comentário vale 2, compartilhamento 3, 50 visualizações valem 1.
  assert.equal(pontuacao({ curtidas: 10, comentarios: 2, compartilhamentos: 1, visualizacoes: 100 }), 10 + 4 + 3 + 2);
  assert.equal(formatoDoConteudo({ videoUrl: 'x.mp4', imageUrl: 'y.jpg' }), 'video');
  assert.equal(formatoDoConteudo({ imageUrl: 'y.jpg' }), 'imagem');
  assert.equal(formatoDoConteudo({}), 'texto');
});

test('Com menos de 6 posts medidos a IA não inventa regra', () => {
  const a = aprenderPadroes([item({ titulo: 'Você sabia?', curtidas: 50 }), item({ titulo: 'Sim', curtidas: 1 })]);
  assert.equal(a.status, 'aprendendo');
  assert.equal(a.licoes.length, 0);
  assert.equal(blocoPromptAprendizado({ ...a, melhores: [] }), '');
});

test('Pergunta no título vence com evidência: vira lição com números e instrução para a IA', () => {
  const itens = [
    item({ titulo: 'Você conhece o seu Orixá?', curtidas: 40 }),
    item({ titulo: 'Qual carta te representa?', curtidas: 36 }),
    item({ titulo: 'Ele vai voltar?', curtidas: 44 }),
    item({ titulo: 'Conheça o tarot online', curtidas: 8 }),
    item({ titulo: 'Baralho cigano gratuito', curtidas: 10 }),
    item({ titulo: 'Oração do dia', curtidas: 9 })
  ];
  const a = aprenderPadroes(itens);
  assert.equal(a.status, 'pronto');
  const licao = a.licoes.find((l) => l.chave === 'titulo_pergunta:sim');
  assert.ok(licao, JSON.stringify(a.licoes));
  assert.match(licao!.texto, /Títulos em forma de pergunta tiveram \d+,\dx mais interação \(3 posts contra 3\)/);
  assert.equal(a.melhores[0].titulo, 'Ele vai voltar?');
  const bloco = blocoPromptAprendizado(a);
  assert.match(bloco, /APRENDIZADO COM RESULTADOS REAIS/);
  assert.match(bloco, /forma de pergunta/);
  assert.match(bloco, /NÃO copie/);
  assert.match(bloco, /não autorizam inventar/);
});

test('Diferença pequena (menos de 1,3x) não vira regra: coincidência não é lição', () => {
  const itens = [
    item({ titulo: 'A?', curtidas: 11 }), item({ titulo: 'B?', curtidas: 10 }), item({ titulo: 'C?', curtidas: 12 }),
    item({ titulo: 'D', curtidas: 10 }), item({ titulo: 'E', curtidas: 11 }), item({ titulo: 'F', curtidas: 10 })
  ];
  assert.equal(aprenderPadroes(itens).licoes.find((l) => l.chave.startsWith('titulo_pergunta')), undefined);
});

test('Cada rede é comparada com ela mesma (YouTube com visualizações não engole o Facebook)', () => {
  const itens = [
    item({ rede: 'youtube', titulo: 'Vídeo 1', curtidas: 1000, formato: 'video' }),
    item({ rede: 'youtube', titulo: 'Vídeo 2', curtidas: 1100, formato: 'video' }),
    item({ rede: 'facebook', titulo: 'Post campeão', curtidas: 90 }),
    item({ rede: 'facebook', titulo: 'Post 2', curtidas: 5 })
  ];
  const a = aprenderPadroes(itens, 2);
  assert.equal(a.melhores[0].titulo, 'Post campeão');
});

test('Histórico registra o que entrou e o que saiu', () => {
  const l = (chave: string) => ({ chave, texto: chave, instrucao: '', fator: 2, aFavor: 3, contra: 3 });
  assert.deepEqual(diferencasLicoes([l('a'), l('b')], [l('b'), l('c')]), { entrou: ['c'], saiu: ['a'] });
});

function respostaJson(status: number, body: any): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function semear() {
  resetMemoryDb();
  limparCacheAprendizadoParaTestes();
  const db = firestore();
  for (const provider of ['facebook', 'instagram', 'youtube']) {
    await db.collection(COLLECTIONS.socialConnections).doc(`c_${provider}`).set({
      id: `c_${provider}`, userId: 'owner', companyId: 'proj_tarot', provider, status: 'connected',
      accessToken: `tok_${provider}`, expiresAt: new Date(Date.now() + 86_400_000).toISOString()
    });
  }
  const titulos = ['Ele vai voltar?', 'Qual carta te representa?', 'Você conhece seu anjo?', 'Tarot online grátis', 'Baralho cigano', 'Oração do dia'];
  for (let i = 0; i < titulos.length; i++) {
    await db.collection(COLLECTIONS.contentItems).doc(`c${i}`).set({ userId: 'owner', companyId: 'proj_tarot', headline: titulos[i], body: `Texto ${i}`, hashtags: ['#a', '#b'], imageUrl: 'https://x/y.jpg' });
    await db.collection(COLLECTIONS.scheduledPosts).doc(`p${i}`).set({
      userId: 'owner', companyId: 'proj_tarot', projectId: 'proj_tarot', contentItemId: `c${i}`, status: 'published',
      publishedAt: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
      publicationResults: [
        { provider: 'facebook', success: true, externalId: `fb_${i}` },
        { provider: 'instagram', success: true, externalId: `ig_${i}` },
        { provider: 'tiktok', success: true, externalId: `tt_${i}`, deliveryMode: 'draft' }
      ]
    });
  }
  // Post antigo (fora dos 30 dias) e post com falha: não entram.
  await db.collection(COLLECTIONS.scheduledPosts).doc('velho').set({ userId: 'owner', companyId: 'proj_tarot', status: 'published', publishedAt: '2025-01-01T00:00:00.000Z', publicationResults: [{ provider: 'facebook', success: true, externalId: 'fb_velho' }] });
  await db.collection(COLLECTIONS.scheduledPosts).doc('falhou').set({ userId: 'owner', companyId: 'proj_tarot', status: 'failed', publishedAt: new Date().toISOString(), publicationResults: [{ provider: 'facebook', success: false, externalId: null }] });
}

test('Coleta lê as redes oficiais, aprende e a IA aplica sozinha no próximo post', async () => {
  await semear();
  const urls: string[] = [];
  setLearningFetchForTesting(async (url) => {
    urls.push(url);
    const n = Number((url.match(/(?:fb|ig)_(\d+)/) || [])[1]);
    const pergunta = n <= 2; // os 3 primeiros títulos são perguntas
    if (url.includes('fb_')) return respostaJson(200, { reactions: { summary: { total_count: pergunta ? 50 : 6 } }, comments: { summary: { total_count: pergunta ? 5 : 1 } }, shares: { count: 0 } });
    if (url.includes('ig_')) return respostaJson(200, { like_count: pergunta ? 80 : 10, comments_count: pergunta ? 9 : 1 });
    return respostaJson(404, {});
  });
  try {
    const r = await coletarEAprender({ budgetMs: 60_000 });
    assert.equal(r.ran, true);
    assert.equal(r.lidos, 12, JSON.stringify(r));
    assert.equal(r.falhas, 0);
    assert.ok(!urls.some((u) => u.includes('tt_') || u.includes('fb_velho')), 'TikTok (rascunho) e posts antigos não são consultados');
    assert.ok(urls.every((u) => u.startsWith('https://graph.facebook.com/')), urls.join('\n'));

    const doc = (await firestore().collection(COLLECTIONS.socialLearning).doc('proj_tarot').get()).data();
    assert.equal(doc.status, 'pronto');
    assert.equal(doc.amostras, 12);
    assert.ok(doc.licoes.some((l: any) => l.chave === 'titulo_pergunta:sim'), JSON.stringify(doc.licoes));
    assert.equal(doc.historico.length, 1);
    assert.ok(doc.historico[0].entrou.length >= 1);

    const post = (await firestore().collection(COLLECTIONS.scheduledPosts).doc('p0').get()).data();
    assert.equal(post.aprendizado.metricas.facebook.curtidas, 50);
    assert.equal(post.aprendizado.conteudo.titulo, 'Ele vai voltar?');
    assert.equal(post.status, 'published', 'a coleta nunca muda o status da publicação');

    // Intervalo de 3 horas: rodar de novo logo em seguida não chama as redes.
    urls.length = 0;
    const again = await coletarEAprender({ budgetMs: 60_000 });
    assert.equal(again.ran, false);
    assert.equal(urls.length, 0);

    // A IA aplica sozinha: o pedido do próximo post do projeto leva as lições.
    const bloco = await carregarBlocoAprendizado('proj_tarot');
    assert.match(bloco, /forma de pergunta/);
    assert.equal(await carregarBlocoAprendizado('outro_projeto'), '');

    await updateMasterAutomationControl('owner', { globalEnabled: true, pauseAllExternalApis: false } as any);
    // Geração real passa pelos portões de automação: usa dois projetos oficiais do Portal.
    await seedPortalProjectsIfEmpty();
    const [p1, p2] = (await listAllPortalProjectsFromDb()).map((p: any) => p.id);
    await firestore().collection(COLLECTIONS.socialLearning).doc(p1).set((await firestore().collection(COLLECTIONS.socialLearning).doc('proj_tarot').get()).data());
    limparCacheAprendizadoParaTestes();
    await generatePost({ userId: 'owner', company: { id: p1, name: 'Com lição' }, topic: 'tarot do amor' });
    await generatePost({ userId: 'owner', company: { id: p2, name: 'Sem lição' }, topic: 'tarot do amor' });
    const execs = (await firestore().collection(COLLECTIONS.aiExecutions).get()).docs.map((d: any) => d.data());
    const comLicao = execs.find((e: any) => e.companyId === p1);
    const semLicao = execs.find((e: any) => e.companyId === p2);
    assert.ok(comLicao && semLicao);
    assert.ok(comLicao.promptLength > semLicao.promptLength + 100, `${comLicao.promptLength} x ${semLicao.promptLength}`);

    const painel = await painelAprendizado();
    assert.equal(painel.projetos.length, 2);
    assert.equal(painel.status.lidos, 12);
  } finally {
    setLearningFetchForTesting(null);
  }
});

test('Token vencido/sem permissão: avisa para reconectar e não quebra nada', async () => {
  await semear();
  setLearningFetchForTesting(async () => respostaJson(400, { error: { code: 190, message: 'Error validating access token: Session has expired' } }));
  try {
    const r = await coletarEAprender({ budgetMs: 60_000, force: true });
    assert.equal(r.ran, true);
    assert.equal(r.lidos, 0);
    assert.ok(r.falhas! > 0);
    assert.ok(r.avisos!.some((a) => /Reconecte o facebook/.test(a)), JSON.stringify(r.avisos));
    // O painel mostra o porquê, agrupado por rede e mensagem.
    const fb = r.motivosFalha!.find((m) => m.rede === 'facebook');
    assert.ok(fb && fb.vezes === 6 && /has expired/.test(fb.erro), JSON.stringify(r.motivosFalha));
    const post = (await firestore().collection(COLLECTIONS.scheduledPosts).doc('p0').get()).data();
    assert.ok(post.aprendizado.erros.facebook);
    assert.equal(await carregarBlocoAprendizado('proj_tarot'), '');
  } finally {
    setLearningFetchForTesting(null);
  }
});

test('YouTube sem a permissão de leitura pede para reconectar uma vez', async () => {
  resetMemoryDb();
  limparCacheAprendizadoParaTestes();
  const db = firestore();
  await db.collection(COLLECTIONS.socialConnections).doc('c_youtube').set({ id: 'c_youtube', userId: 'owner', companyId: 'p', provider: 'youtube', status: 'connected', accessToken: 'tok', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  await db.collection(COLLECTIONS.scheduledPosts).doc('yt').set({ userId: 'owner', companyId: 'p', projectId: 'p', status: 'published', publishedAt: new Date().toISOString(), publicationResults: [{ provider: 'youtube', success: true, externalId: 'abc123' }] });
  const vistos: Array<{ url: string; auth?: string }> = [];
  setLearningFetchForTesting(async (url, init) => {
    vistos.push({ url, auth: (init?.headers as any)?.Authorization });
    return respostaJson(403, { error: { message: 'Request had insufficient authentication scopes.' } });
  });
  try {
    const r = await coletarEAprender({ budgetMs: 60_000, force: true });
    assert.equal(vistos[0].url, 'https://www.googleapis.com/youtube/v3/videos?part=statistics&id=abc123');
    assert.equal(vistos[0].auth, 'Bearer tok');
    assert.ok(r.avisos!.some((a) => /Reconecte o YouTube/.test(a)));
  } finally {
    setLearningFetchForTesting(null);
  }
});

test('Facebook sem a permissão de comentários: lê reações e compartilhamentos mesmo assim', async () => {
  const { lerMetricasDaRede } = await import('../server/production/socialLearning.js');
  const vistos: string[] = [];
  setLearningFetchForTesting(async (url) => {
    vistos.push(decodeURIComponent(url));
    if (decodeURIComponent(url).includes('comments.summary')) {
      return respostaJson(400, { error: { code: 10, message: "(#10) This endpoint requires the 'pages_read_user_content' permission or the 'Page Public Content Access' feature." } });
    }
    return respostaJson(200, { reactions: { summary: { total_count: 21 } }, shares: { count: 4 } });
  });
  try {
    const r = await lerMetricasDaRede('facebook', '111_222', 'tok');
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.metricas, { curtidas: 21, comentarios: 0, compartilhamentos: 4, visualizacoes: null });
    assert.equal(vistos.length, 2);
    assert.ok(!vistos[1].includes('comments'));
  } finally {
    setLearningFetchForTesting(null);
  }
});

test('Facebook: foto sem "shares" e sem permissão de comentários cai para só reações', async () => {
  const { lerMetricasDaRede } = await import('../server/production/socialLearning.js');
  setLearningFetchForTesting(async (url) => {
    const u = decodeURIComponent(url);
    if (u.includes('comments.summary')) return respostaJson(400, { error: { code: 10, message: '(#10) permission' } });
    if (u.includes('shares')) return respostaJson(400, { error: { code: 100, message: '(#100) Tried accessing nonexisting field (shares)' } });
    return respostaJson(200, { reactions: { summary: { total_count: 9 } } });
  });
  try {
    const r = await lerMetricasDaRede('facebook', '333', 'tok');
    assert.deepEqual(r.metricas, { curtidas: 9, comentarios: 0, compartilhamentos: 0, visualizacoes: null });
  } finally {
    setLearningFetchForTesting(null);
  }
});

test('Facebook: token vencido não fica tentando outras combinações', async () => {
  const { lerMetricasDaRede } = await import('../server/production/socialLearning.js');
  let chamadas = 0;
  setLearningFetchForTesting(async () => { chamadas += 1; return respostaJson(400, { error: { code: 190, message: 'expired' } }); });
  try {
    const r = await lerMetricasDaRede('facebook', '1', 'tok');
    assert.equal(r.ok, false);
    assert.equal(r.reconectar, true);
    assert.equal(chamadas, 1);
  } finally {
    setLearningFetchForTesting(null);
  }
});

test('Facebook sem permissão: para de insistir e deixa as chamadas para o Instagram', async () => {
  await semear();
  const urls: string[] = [];
  setLearningFetchForTesting(async (url) => {
    urls.push(url);
    if (url.includes('fb_')) return respostaJson(400, { error: { code: 10, message: "(#10) This endpoint requires the 'pages_read_user_content' permission" } });
    return respostaJson(200, { like_count: 7, comments_count: 1 });
  });
  try {
    const r = await coletarEAprender({ budgetMs: 60_000, force: true });
    const fb = urls.filter((u) => u.includes('fb_'));
    assert.equal(fb.length, 4, 'só o primeiro post do Facebook (4 combinações de campos)');
    assert.equal(r.lidos, 6, 'os 6 posts do Instagram foram lidos');
    assert.equal(r.falhas, 1);
    assert.ok(r.avisos!.some((a) => /pages_read_user_content/.test(a)), JSON.stringify(r.avisos));
  } finally {
    setLearningFetchForTesting(null);
  }
});

test('Permissão de leitura do Facebook só é pedida quando liberada no app da Meta', async () => {
  const { createOAuthUrl } = await import('../server/production/social.js');
  resetMemoryDb();
  const escopos = async () => (new URL((await createOAuthUrl({ provider: 'facebook', userId: 'u1', companyId: 'c1' })).url).searchParams.get('scope') || '').split(',');
  try {
    assert.ok(!(await escopos()).includes('pages_read_user_content'));
    process.env.META_FACEBOOK_READ_USER_CONTENT = '1';
    const com = await escopos();
    assert.ok(com.includes('pages_read_user_content'));
    assert.ok(com.includes('pages_manage_posts'));
  } finally {
    delete process.env.META_FACEBOOK_READ_USER_CONTENT;
  }
});
