import test from 'node:test';
import assert from 'node:assert/strict';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import {
  FONTES, blocoPromptInvestigador, extrairDescobertas, idNoticia, juntarMemoria, lerFeed, promptInvestigador,
  recentes, recomendacoesAtivas, validarDescobertas, type Descoberta
} from '../server/production/investigadorCore.js';
import {
  carregarBlocoInvestigador, investigar, limparCacheInvestigadorParaTestes, painelInvestigador, setInvestigadorDepsForTesting
} from '../server/production/investigador.js';
import { updateMasterAutomationControl } from '../server/production/automationGate.js';
import { generatePost } from '../server/production/ai.js';

const AGORA = Date.parse('2026-12-18T15:00:00.000Z');
const META = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Newsroom | Meta Newsroom</title>
<item><title>Tell Your Story With New Muse Image and Video Features</title><link>https://about.fb.com/news/2026/12/muse-image-video/</link><pubDate>Wed, 16 Dec 2026 10:00:38 +0000</pubDate><category>Instagram</category><description><![CDATA[<p>New ways to create Reels &amp; Stories.</p>]]></description></item>
<item><title>Disrupting the Connectivity Behind Myanmar-Based Scam Centers</title><link>https://about.fb.com/news/2026/12/scam-centers/</link><pubDate>Wed, 16 Dec 2026 11:00:12 +0000</pubDate><description>Security update.</description></item>
<item><title>Notícia antiga</title><link>https://about.fb.com/news/2025/01/velha/</link><pubDate>Mon, 06 Jan 2025 10:00:00 +0000</pubDate><description>x</description></item>
</channel></rss>`;
const YT = `<rss version="2.0"><channel><title>YouTube Insider</title><item><title>New Shorts remix tools</title><link>https://blog.youtube/news-and-events/shorts-remix/</link><pubDate>Thu, 17 Dec 2026 19:00:00 +0000</pubDate><description>Shorts creators can now...</description></item></channel></rss>`;
const GOOGLE = `<rss version="2.0"><channel><title>Google Search Central Blog</title><item><title>How to be heard within the AI search conversation</title><link>https://developers.google.com/search/blog/2026/12/ai-search</link><pubDate>Tue, 01 Dec 2026 00:00:00 +0000</pubDate><description>Guidance for site owners.</description></item></channel></rss>`;

test('Fontes oficiais: Meta, YouTube e Google Search Central', () => {
  assert.deepEqual(FONTES.map((f) => f.url), ['https://about.fb.com/news/feed/', 'https://blog.youtube/rss/', 'https://developers.google.com/search/blog/feed.xml']);
});

test('Lê o feed oficial, limpa HTML e fica só com notícias dos últimos 21 dias', () => {
  const n = lerFeed(META, FONTES[0]);
  assert.equal(n.length, 3);
  assert.equal(n[0].titulo, 'Tell Your Story With New Muse Image and Video Features');
  assert.equal(n[0].resumo, 'New ways to create Reels & Stories.');
  assert.equal(n[0].id, idNoticia('https://about.fb.com/news/2026/12/muse-image-video/'));
  assert.equal(n[0].data, '2026-12-16T10:00:38.000Z');
  assert.equal(recentes(n, AGORA).length, 2);
});

test('Validação: só descobertas que citam notícia real, com texto e campos dentro do permitido', () => {
  const noticias = recentes(lerFeed(META, FONTES[0]), AGORA);
  const [muse, golpe] = noticias;
  const resposta = JSON.stringify({ descobertas: [
    { noticiaId: muse.id, titulo: 'Conte sua história com os novos recursos do Muse', plataforma: 'instagram', oQueMudou: 'Novas ferramentas para criar Reels e Stories.', impacto: 'Mais formatos nativos.', recomendacao: 'No Instagram, priorize Reels.', tipo: 'post', confianca: 'confirmado_oficial', relevancia: 4 },
    { noticiaId: 'inventada', plataforma: 'instagram', oQueMudou: 'Algoritmo secreto', recomendacao: 'x', relevancia: 5 },
    { noticiaId: golpe.id, plataforma: 'marte', oQueMudou: 'Segurança', recomendacao: '', confianca: 'qualquer', relevancia: 9 },
    { noticiaId: muse.id, plataforma: 'instagram', oQueMudou: 'duplicada' }
  ] });
  const d = validarDescobertas(resposta, noticias, '2026-12-18T15:00:00.000Z')!;
  assert.equal(d.length, 2);
  assert.equal(d[0].link, 'https://about.fb.com/news/2026/12/muse-image-video/');
  assert.equal(d[0].confianca, 'confirmado_oficial');
  assert.equal(d[0].titulo, 'Conte sua história com os novos recursos do Muse');
  assert.equal(d[1].titulo, 'Disrupting the Connectivity Behind Myanmar-Based Scam Centers', 'sem tradução fica o original');
  assert.equal(d[0].tipo, 'post');
  assert.equal(d[1].tipo, 'acao_manual', 'sem tipo informado não entra nos posts');
  assert.equal(d[1].plataforma, 'geral');
  assert.equal(d[1].confianca, 'indicio');
  assert.equal(d[1].relevancia, 5);
  assert.equal(validarDescobertas('não é json', noticias, ''), null);
  assert.deepEqual(validarDescobertas('{"descobertas":[]}', noticias, ''), []);
  const cortada = `{"descobertas":[{"noticiaId":"${muse.id}","plataforma":"instagram","oQueMudou":"x","relevancia":3},{"noticiaId":"${golpe.id}","oQue`;
  assert.equal(extrairDescobertas(cortada)!.length, 1);
  const p = promptInvestigador(noticias);
  assert.match(p, /Não invente nada/);
  assert.match(p, new RegExp(`\\[${muse.id}\\]`));
});

const desc = (id: string, data: string, relevancia: number, recomendacao: string, tipo: 'post' | 'acao_manual' = 'post'): Descoberta => ({
  noticiaId: id, fonte: 'meta', link: `https://x/${id}`, data, plataforma: 'instagram', titulo: id, oQueMudou: 'm', impacto: '', recomendacao, tipo, confianca: 'confirmado_oficial', relevancia, descobertoEm: ''
});

test('Memória sem repetição e só recomendações em vigor (ação prática, relevância 3+, até 60 dias)', () => {
  const mem = juntarMemoria([desc('a', '2026-12-01T00:00:00Z', 4, 'r')], [desc('a', '2026-12-01T00:00:00Z', 4, 'r'), desc('b', '2026-12-16T00:00:00Z', 5, 'Prefira Reels.')]);
  assert.deepEqual(mem.map((d) => d.noticiaId), ['b', 'a']);
  const ativas = recomendacoesAtivas([
    desc('ok', '2026-12-10T00:00:00Z', 4, 'Prefira Reels.'),
    desc('fraca', '2026-12-10T00:00:00Z', 2, 'x'),
    desc('sem_acao', '2026-12-10T00:00:00Z', 5, ''),
    desc('velha', '2026-09-01T00:00:00Z', 5, 'y'),
    desc('relatorio', '2026-12-10T00:00:00Z', 5, 'Acesse os novos relatórios do Search Console.', 'acao_manual')
  ], AGORA);
  assert.deepEqual(ativas.map((d) => d.noticiaId), ['ok']);
  assert.match(blocoPromptInvestigador(ativas), /NOVIDADES OFICIAIS DAS REDES[\s\S]*Prefira Reels\. \(instagram; fonte oficial de 2026-12-10\)/);
  assert.equal(blocoPromptInvestigador([]), '');
});

function feeds(url: string): Response {
  if (url.includes('about.fb.com')) return new Response(META, { status: 200 });
  if (url.includes('blog.youtube')) return new Response(YT, { status: 200 });
  if (url.includes('developers.google.com')) return new Response(GOOGLE, { status: 200 });
  return new Response('', { status: 404 });
}

test('Investigação completa: lê os 3 feeds, a IA analisa só o novo, aplica nos posts', async () => {
  resetMemoryDb();
  limparCacheInvestigadorParaTestes();
  await updateMasterAutomationControl('owner', { globalEnabled: true, pauseAllExternalApis: false } as any);
  let chamadasIA = 0;
  setInvestigadorDepsForTesting({
    fetch: async (url) => feeds(url),
    ai: async (prompt) => {
      chamadasIA += 1;
      const id = (prompt.match(/\[([0-9a-f]{16})\][^\n]*New Shorts remix tools/) || [])[1];
      return JSON.stringify({ descobertas: [{ noticiaId: id, plataforma: 'youtube', oQueMudou: 'Novas ferramentas de remix nos Shorts.', impacto: 'Mais alcance para Shorts remixáveis.', recomendacao: 'No YouTube, publique Shorts verticais curtos que permitam remix.', tipo: 'post', confianca: 'confirmado_oficial', relevancia: 4 }] });
    }
  });
  try {
    const r = await investigar({ budgetMs: 150_000, nowMs: AGORA });
    assert.equal(r.ran, true, JSON.stringify(r));
    assert.equal(r.noticias, 4);
    assert.equal(r.novas, 4);
    assert.equal(r.descobertas, 1);
    assert.equal(r.analisadoPelaIA, true);

    const painel = await painelInvestigador();
    assert.deepEqual(painel.fontes.map((f: any) => f.noticias), [2, 1, 1]);
    assert.equal(painel.descobertas[0].plataforma, 'youtube');
    assert.equal(painel.ativas.length, 1);

    // Mesmo dia: não roda de novo. Rodando forçado: as notícias já analisadas não voltam para a IA.
    assert.equal((await investigar({ budgetMs: 150_000, nowMs: AGORA + 3_600_000 })).reason, 'ja_rodou_hoje');
    const de_novo = await investigar({ budgetMs: 150_000, nowMs: AGORA, force: true });
    assert.equal(de_novo.novas, 0);
    assert.equal(chamadasIA, 1);

    limparCacheInvestigadorParaTestes();
    assert.match(await carregarBlocoInvestigador(), /Shorts verticais curtos/);

    // Entra no pedido de post de qualquer projeto.
    const { seedPortalProjectsIfEmpty, listAllPortalProjectsFromDb } = await import('../server/production/almaPortfolio.js');
    await seedPortalProjectsIfEmpty();
    const [p1] = await listAllPortalProjectsFromDb();
    await generatePost({ userId: 'owner', company: { id: p1.id, name: p1.name }, topic: 'x' });
    const primeira = (await firestore().collection(COLLECTIONS.aiExecutions).get()).docs.map((d: any) => ({ id: d.id, ...d.data() }));
    assert.equal(primeira.length, 1);
    const comNovidade = primeira[0];
    limparCacheInvestigadorParaTestes();
    await firestore().collection(COLLECTIONS.algorithmIntel).doc('memoria').set({ descobertas: [] });
    await generatePost({ userId: 'owner', company: { id: p1.id, name: p1.name }, topic: 'x' });
    const semNovidade = (await firestore().collection(COLLECTIONS.aiExecutions).get()).docs.map((d: any) => ({ id: d.id, ...d.data() })).find((e: any) => e.id !== comNovidade.id)!;
    assert.ok(comNovidade.promptLength > semNovidade.promptLength + 50, `${comNovidade.promptLength} x ${semNovidade.promptLength}`);
  } finally {
    setInvestigadorDepsForTesting({ fetch: null, ai: null });
  }
});

test('Botão Mestre desligado: lê as notícias, não chama IA e não marca como analisadas', async () => {
  resetMemoryDb();
  await updateMasterAutomationControl('owner', { globalEnabled: false, pauseAllExternalApis: false } as any);
  let chamou = false;
  setInvestigadorDepsForTesting({ fetch: async (url) => feeds(url), ai: async () => { chamou = true; return '{}'; } });
  try {
    const r = await investigar({ budgetMs: 150_000, nowMs: AGORA });
    assert.equal(chamou, false);
    assert.equal(r.descobertas, 0);
    assert.ok(r.avisos!.some((a) => /Botão Mestre desligado/.test(a)));
    const mem = (await firestore().collection(COLLECTIONS.algorithmIntel).doc('memoria').get()).data();
    assert.equal(mem.analisadas.length, 0, 'ficam para a IA analisar quando o Botão Mestre for ligado');
    assert.equal(mem.ultimasNoticias.length, 4);
  } finally {
    setInvestigadorDepsForTesting({ fetch: null, ai: null });
  }
});

test('Fonte fora do ar vira aviso; antes das 8h não roda', async () => {
  resetMemoryDb();
  await updateMasterAutomationControl('owner', { globalEnabled: true, pauseAllExternalApis: false } as any);
  setInvestigadorDepsForTesting({
    fetch: async (url) => (url.includes('blog.youtube') ? new Response('', { status: 503 }) : feeds(url)),
    ai: async () => '{"descobertas":[]}'
  });
  try {
    assert.equal((await investigar({ budgetMs: 150_000, nowMs: Date.parse('2026-12-18T09:00:00.000Z') })).reason, 'antes_das_8h');
    const r = await investigar({ budgetMs: 150_000, nowMs: AGORA });
    assert.equal(r.ran, true);
    assert.ok(r.avisos!.some((a) => /YouTube: não respondeu \(HTTP 503\)/.test(a)), JSON.stringify(r.avisos));
    assert.equal(r.noticias, 3);
  } finally {
    setInvestigadorDepsForTesting({ fetch: null, ai: null });
  }
});

test('Ação manual (ferramenta, relatório, API) aparece no painel mas não entra no pedido dos posts', () => {
  const noticias = recentes(lerFeed(GOOGLE, FONTES[2]), AGORA);
  const r = JSON.stringify({ descobertas: [{ noticiaId: noticias[0].id, plataforma: 'google', oQueMudou: 'Novos relatórios.', recomendacao: 'Acesse os novos relatórios do Search Console.', tipo: 'acao_manual', confianca: 'confirmado_oficial', relevancia: 5 }] });
  const d = validarDescobertas(r, noticias, '2026-12-18T00:00:00Z')!;
  assert.equal(d[0].tipo, 'acao_manual');
  assert.equal(blocoPromptInvestigador(recomendacoesAtivas(d, AGORA)), '');
  assert.match(promptInvestigador(noticias), /"acao_manual" para tudo que é feito fora do post/);
});
