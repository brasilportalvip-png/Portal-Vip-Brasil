import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import {
  baseDoPortal, codigoDoLink, comLinksRastreados, destinoComUtm, ehRobo, painelMonetizacao, registrarClique, resumirCliques, urlsDoTexto
} from '../server/production/linksRastreados.js';

const CHROME = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

test('Robôs de prévia não contam; navegador de verdade conta', () => {
  for (const ua of ['facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'WhatsApp/2.23.20.0', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'TelegramBot (like TwitterBot)', 'curl/8.4.0', '']) assert.equal(ehRobo(ua), true, ua);
  assert.equal(ehRobo(CHROME), false);
  assert.equal(ehRobo('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/450.0]'), false, 'navegador interno do app do Facebook é gente');
});

test('UTM no destino sem apagar o que já existe', () => {
  assert.equal(destinoComUtm('https://www.magiadascrencas.com.br/', 'facebook', 'proj_magia'), 'https://www.magiadascrencas.com.br/?utm_source=facebook&utm_medium=social&utm_campaign=portalvip_proj_magia');
  assert.equal(destinoComUtm('https://x.com/a?utm_source=blog', 'facebook', 'p'), 'https://x.com/a?utm_source=blog&utm_medium=social&utm_campaign=portalvip_p');
});

test('Acha os endereços do texto (sem pontuação final) e ignora o próprio link curto', () => {
  const t = `Acesse https://www.magiadascrencas.com.br/consulta. Ou baixe: https://play.google.com/store/apps/details?id=com.x! Já rastreado: ${baseDoPortal()}/ir/abcdef1234`;
  assert.deepEqual(urlsDoTexto(t), ['https://www.magiadascrencas.com.br/consulta', 'https://play.google.com/store/apps/details?id=com.x']);
});

test('Publicação: troca os endereços pelo link do Portal e o clique redireciona e conta', async () => {
  resetMemoryDb();
  const content = { headline: 'Tarot do amor', body: 'Faça sua consulta: https://www.magiadascrencas.com.br/tarot', cta: 'https://www.magiadascrencas.com.br/tarot', hashtags: ['#tarot'] };
  const novo = await comLinksRastreados(content, { postId: 'post1', provider: 'facebook', projectId: 'proj_magia', titulo: 'Tarot do amor' });
  const codigo = codigoDoLink('post1', 'facebook', 'https://www.magiadascrencas.com.br/tarot');
  const curto = `${baseDoPortal()}/ir/${codigo}`;
  assert.equal(novo.body, `Faça sua consulta: ${curto}`);
  assert.equal(novo.cta, curto);
  assert.equal(novo.headline, 'Tarot do amor');
  assert.deepEqual(novo.hashtags, ['#tarot']);
  assert.equal(content.body.includes('/ir/'), false, 'não altera o conteúdo original');

  // Republicar o mesmo post na mesma rede reaproveita o código e não zera os cliques.
  const agora = Date.parse('2026-12-18T15:00:00.000Z');
  assert.equal(await registrarClique(codigo, CHROME, agora), 'https://www.magiadascrencas.com.br/tarot?utm_source=facebook&utm_medium=social&utm_campaign=portalvip_proj_magia');
  await registrarClique(codigo, 'facebookexternalhit/1.1', agora);
  await comLinksRastreados(content, { postId: 'post1', provider: 'facebook', projectId: 'proj_magia' });
  await registrarClique(codigo, CHROME, agora + 60_000);
  const doc = (await firestore().collection(COLLECTIONS.trackedLinks).doc(codigo).get()).data();
  assert.equal(doc.cliques, 2, 'robô não conta');
  assert.equal(doc.porDia['2026-12-18'], 2);
  assert.equal(doc.destino, 'https://www.magiadascrencas.com.br/tarot');
  assert.ok(!JSON.stringify(doc).includes('Mozilla'), 'não guarda dados de quem clicou');

  // Outra rede = outro código (clique separado por rede).
  const ig = await comLinksRastreados(content, { postId: 'post1', provider: 'instagram', projectId: 'proj_magia' });
  assert.notEqual(ig.cta, curto);

  assert.equal(await registrarClique('naoexiste1', CHROME), null);
  assert.equal(await registrarClique('../../x', CHROME), null);
});

test('Sem endereço no texto ou em erro: publica o conteúdo original', async () => {
  resetMemoryDb();
  const c = { headline: 'Sem link', body: 'Texto', cta: 'Saiba mais no perfil' };
  assert.equal(await comLinksRastreados(c, { postId: 'p', provider: 'facebook', projectId: 'x' }), c);
  assert.equal(await comLinksRastreados(c, { postId: '', provider: 'facebook', projectId: 'x' }), c);
});

test('Resumo do painel: 7 e 30 dias, por projeto, por rede e top posts', async () => {
  const agora = Date.parse('2026-12-18T15:00:00.000Z');
  const r = resumirCliques([
    { projectId: 'a', provider: 'facebook', titulo: 'Post A', destino: 'x', porDia: { '2026-12-18': 3, '2026-12-01': 2, '2026-10-01': 9 } },
    { projectId: 'b', provider: 'instagram', titulo: 'Post B', destino: 'y', porDia: {} }
  ], agora);
  assert.equal(r.total7, 3);
  assert.equal(r.total30, 5);
  assert.deepEqual(r.porProjeto.map((p) => [p.projectId, p.c30]), [['a', 5], ['b', 0]]);
  assert.deepEqual(r.topPosts.map((t) => t.titulo), ['Post A']);
  resetMemoryDb();
  const vazio = await painelMonetizacao(agora);
  assert.equal(vazio.links, 0);
});

test('Rota pública /ir/ chega ao servidor na Vercel e responde no Express', () => {
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const i = vercel.routes.findIndex((r: any) => r.src === '^/ir/[A-Za-z0-9]{6,24}/?$' && r.dest === '/api/index.ts');
  const fs = vercel.routes.findIndex((r: any) => r.handle === 'filesystem');
  assert.ok(i >= 0 && i < fs, 'rota antes do filesystem/SPA');
  const app = readFileSync('server/app.ts', 'utf8');
  assert.match(app, /app\.get\(\/\^\\\/ir\\\/\(\[A-Za-z0-9\]\{6,24\}\)\\\/\?\$\//);
  assert.match(app, /res\.redirect\(302, destino\)/);
  const pub = readFileSync('server/production/scheduledPublisherR8.ts', 'utf8');
  assert.match(pub, /content: conteudoComLinks/);
});
