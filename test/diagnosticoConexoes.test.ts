import test from 'node:test';
import assert from 'node:assert/strict';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import { diagnosticarConexoes, setDiagnosticoFetchForTesting } from '../server/production/diagnosticoConexoes.js';

const resp = (status: number, body: any) => new Response(JSON.stringify(body), { status });

async function semear(ytScopes: string[]) {
  resetMemoryDb();
  const db = firestore();
  await db.collection(COLLECTIONS.socialConnections).doc('fb').set({ userId: 'o', companyId: 'p', provider: 'facebook', status: 'connected', accessToken: 'TOKEN_SECRETO_FB', accountName: 'Portal Vip', connectedAt: '2026-12-18T16:30:00.000Z', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  await db.collection(COLLECTIONS.socialConnections).doc('yt').set({ userId: 'o', companyId: 'p', provider: 'youtube', status: 'connected', accessToken: 'tok', accountName: 'Canal', scopes: ytScopes, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
}

test('Diagnóstico: mostra o que a Meta realmente liberou, sem vazar token', async () => {
  await semear(['https://www.googleapis.com/auth/youtube.upload']);
  const urls: string[] = [];
  setDiagnosticoFetchForTesting(async (url) => {
    urls.push(url);
    return resp(200, { data: { is_valid: true, type: 'PAGE', scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] } });
  });
  delete process.env.META_FACEBOOK_READ_USER_CONTENT;
  try {
    const d = await diagnosticarConexoes();
    const texto = JSON.stringify(d);
    assert.ok(!texto.includes('TOKEN_SECRETO_FB'), 'nunca devolve o token');
    assert.ok(urls[0].includes('/debug_token?input_token='));
    const variavel = d.itens.find((i) => i.titulo.includes('META_FACEBOOK_READ_USER_CONTENT'))!;
    assert.equal(variavel.ok, false);
    const pagina = d.itens.find((i) => i.titulo.includes('Página Portal Vip'))!;
    assert.equal(pagina.ok, false);
    assert.match(pagina.detalhe, /pages_read_engagement/);
    assert.match(pagina.acao!, /ative a variável/);
    const yt = d.itens.find((i) => i.area === 'YouTube')!;
    assert.equal(yt.ok, false);
    assert.match(yt.acao!, /desconectar o YouTube e conectar de novo/);
    assert.ok(d.itens.some((i) => i.area === 'Search Console' && !i.ok));
  } finally {
    setDiagnosticoFetchForTesting(null);
  }
});

test('Diagnóstico: tudo liberado aparece como OK', async () => {
  await semear(['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly']);
  process.env.META_FACEBOOK_READ_USER_CONTENT = '1';
  setDiagnosticoFetchForTesting(async () => resp(200, { data: { is_valid: true, scopes: ['pages_read_engagement', 'pages_read_user_content'] } }));
  try {
    const d = await diagnosticarConexoes();
    assert.ok(d.itens.find((i) => i.titulo.includes('META_FACEBOOK_READ_USER_CONTENT'))!.ok);
    assert.ok(d.itens.find((i) => i.titulo.includes('leitura liberada') && i.area === 'Facebook'));
    assert.ok(d.itens.find((i) => i.area === 'YouTube')!.ok);
  } finally {
    delete process.env.META_FACEBOOK_READ_USER_CONTENT;
    setDiagnosticoFetchForTesting(null);
  }
});

test('Desconectar: conta compartilhada entre projetos pode ser desconectada pelo dono', async () => {
  const { decisaoDesconectar } = await import('../server/production/social.js');
  const conexao = { userId: 'dono', companyId: 'proj_exu_responde', provider: 'youtube' };
  // Antes: aberta em outro projeto dava "Conexão não encontrada para este projeto".
  assert.deepEqual(decisaoDesconectar(conexao, 'dono', 'proj_magia_crencas'), { permitido: true, compartilhada: true });
  assert.deepEqual(decisaoDesconectar(conexao, 'dono', 'proj_exu_responde'), { permitido: true, compartilhada: false });
  // Outra pessoa nunca apaga a conexão de alguém.
  assert.equal(decisaoDesconectar(conexao, 'intruso', 'proj_exu_responde').permitido, false);
  assert.equal(decisaoDesconectar(null, 'dono', 'proj_exu_responde').permitido, false);
});
