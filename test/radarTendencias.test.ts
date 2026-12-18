import test from 'node:test';
import assert from 'node:assert/strict';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import {
  blocoPromptRadar, buscasEmAlta, casarPorPalavraChave, lerBuscaYoutube, lerTrendsRss, promptRadar, temaDoAutopilot,
  validarRespostaIA, type Sinal
} from '../server/production/radarCore.js';
import {
  atualizarRadar, carregarBlocoRadar, limparCacheRadarParaTestes, painelRadar, setRadarDepsForTesting, temaAutopilotComRadar
} from '../server/production/radarTendencias.js';
import { seedPortalProjectsIfEmpty } from '../server/production/almaPortfolio.js';
import { updateMasterAutomationControl } from '../server/production/automationGate.js';
import { generatePost } from '../server/production/ai.js';

const RSS = `<?xml version="1.0" encoding="UTF-8"?><rss xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ht="https://trends.google.com/trending/rss" version="2.0"><channel>
<title>Daily Search Trends</title>
<item><title>novena de natal</title><ht:approx_traffic>50 mil+</ht:approx_traffic><description/><link>https://trends.google.com/trending/rss?geo=BR</link><pubDate>Fri, 18 Dec 2026 06:00:00 -0300</pubDate>
<ht:news_item><ht:news_item_title>Novena de Natal: veja as orações de cada dia</ht:news_item_title><ht:news_item_snippet/><ht:news_item_url>https://exemplo.com/a</ht:news_item_url><ht:news_item_source>Exemplo</ht:news_item_source></ht:news_item></item>
<item><title>acidente na rodovia</title><ht:approx_traffic>200 mil+</ht:approx_traffic><description/><pubDate>x</pubDate>
<ht:news_item><ht:news_item_title>Acidente deixa feridos &amp; trânsito parado</ht:news_item_title></ht:news_item></item>
<item><title>jogo do brasil</title><ht:approx_traffic>500 mil+</ht:approx_traffic></item>
</channel></rss>`;

test('Lê o RSS oficial do Google Trends com tráfego e manchetes', () => {
  const s = lerTrendsRss(RSS);
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], {
    id: 'gt1', fonte: 'google_trends', texto: 'novena de natal', detalhe: '50 mil+ buscas',
    contexto: ['Novena de Natal: veja as orações de cada dia'],
    url: 'https://trends.google.com/trends/explore?geo=BR&q=novena%20de%20natal'
  });
  assert.equal(s[1].contexto![0], 'Acidente deixa feridos & trânsito parado');
  assert.deepEqual(lerTrendsRss('lixo'), []);
});

test('Search Console: só buscas que cresceram (50%+) e com volume mínimo', () => {
  const atual = [
    { keys: ['tarot do amor online'], impressions: 120, clicks: 4 },
    { keys: ['oração de são miguel'], impressions: 40, clicks: 1 },
    { keys: ['busca estável'], impressions: 100, clicks: 2 },
    { keys: ['pouca coisa'], impressions: 5, clicks: 0 }
  ];
  const anterior = [{ keys: ['tarot do amor online'], impressions: 60, clicks: 2 }, { keys: ['busca estável'], impressions: 95, clicks: 2 }];
  const s = buscasEmAlta(atual, anterior);
  assert.deepEqual(s.map((x) => x.texto), ['tarot do amor online', 'oração de são miguel']);
  assert.match(s[0].detalhe, /120 aparições no Google em 7 dias \(\+100%\)/);
  assert.match(s[1].detalhe, /busca nova/);
});

test('YouTube: vídeos recentes viram sinais presos ao projeto que buscou', () => {
  const s = lerBuscaYoutube({ items: [{ id: { videoId: 'abc' }, snippet: { title: 'Tarot &quot;do amor&quot; semana', channelTitle: 'Canal X' } }] }, 'proj_oraculos_ts', 'yt7_');
  assert.deepEqual(s, [{ id: 'yt7_1', fonte: 'youtube', texto: 'Tarot "do amor" semana', detalhe: 'vídeo recente do canal Canal X', url: 'https://www.youtube.com/watch?v=abc', projectId: 'proj_oraculos_ts' }]);
});

const PROJETOS = [
  { id: 'proj_manual_catolico', name: 'Manual Católico', segment: 'Guia do Cristão, Liturgia & Novenas', keywords: ['manual catolico', 'oracoes catolicas', 'liturgia diaria'] },
  { id: 'proj_oraculos_ts', name: 'Oráculos', segment: 'Motor Oracular', keywords: ['tarot online gratis', 'baralho cigano online'] }
];

test('Sem IA: casa por palavra forte, mas NUNCA usa Google Trends (não filtra tragédia)', () => {
  const sinais: Sinal[] = [
    ...lerTrendsRss(RSS),
    { id: 'sc1', fonte: 'search_console', texto: 'liturgia de hoje', detalhe: '30 aparições' },
    { id: 'yt2_1', fonte: 'youtube', texto: 'Tarot da semana', detalhe: 'vídeo', projectId: 'proj_oraculos_ts' },
    { id: 'yt1_1', fonte: 'youtube', texto: 'Receita de bolo de Natal', detalhe: 'vídeo', projectId: 'proj_manual_catolico' }
  ];
  const ops = casarPorPalavraChave(sinais, PROJETOS);
  assert.deepEqual(ops.map((o) => [o.projectId, o.sinalId]).sort(), [['proj_manual_catolico', 'sc1'], ['proj_oraculos_ts', 'yt2_1']]);
  assert.ok(ops.every((o) => o.metodo === 'palavra_chave'));
  assert.ok(!ops.some((o) => o.fonte === 'google_trends'));
});

test('Resposta da IA: só fica o que aponta para sinal e projeto reais', () => {
  const sinais = [...lerTrendsRss(RSS), { id: 'yt2_1', fonte: 'youtube' as const, texto: 'Tarot da semana', detalhe: 'vídeo', projectId: 'proj_oraculos_ts' }];
  const resposta = JSON.stringify({ oportunidades: [
    { projectId: 'proj_manual_catolico', sinalId: 'gt1', tema: 'Novena de Natal', angulo: 'Guia das orações de cada dia da novena.', porque: 'Liturgia é o tema do projeto.', forca: 5 },
    { projectId: 'proj_manual_catolico', sinalId: 'gt99', tema: 'Inventado', angulo: 'x', forca: 5 },
    { projectId: 'proj_que_nao_existe', sinalId: 'gt1', tema: 'x', angulo: 'y', forca: 3 },
    { projectId: 'proj_manual_catolico', sinalId: 'yt2_1', tema: 'Sinal de outro projeto', angulo: 'z', forca: 3 },
    { projectId: 'proj_oraculos_ts', sinalId: 'yt2_1', tema: 'Tarot da semana', angulo: 'Tiragem semanal.', forca: 9 }
  ] });
  const ops = validarRespostaIA(resposta, sinais, PROJETOS);
  assert.deepEqual(ops.map((o) => [o.projectId, o.sinalId, o.forca]), [['proj_manual_catolico', 'gt1', 5], ['proj_oraculos_ts', 'yt2_1', 5]]);
  assert.equal(ops[0].detalhe, '50 mil+ buscas');
  assert.deepEqual(validarRespostaIA('não é json', sinais, PROJETOS), []);
  const p = promptRadar(sinais, PROJETOS);
  assert.match(p, /Popularidade não é oportunidade/);
  assert.match(p, /tragédias/);
  assert.match(p, /\[gt2\].*acidente na rodovia/);
});

test('Bloco do pedido e tema do Autopilot', () => {
  assert.equal(blocoPromptRadar([]), '');
  const ops: any[] = [{ projectId: 'p', tema: 'Novena de Natal', angulo: 'Guia diário.', porque: '', forca: 4, sinalId: 'gt1', fonte: 'google_trends', detalhe: '50 mil+ buscas', metodo: 'ia' }];
  const b = blocoPromptRadar(ops);
  assert.match(b, /ASSUNTOS EM ALTA AGORA/);
  assert.match(b, /Novena de Natal: Guia diário\. \(fonte: Google Trends Brasil, 50 mil\+ buscas\)/);
  assert.match(b, /Não invente notícias/);
  assert.equal(temaDoAutopilot(ops, 'padrão'), 'Novena de Natal — Guia diário.');
  assert.equal(temaDoAutopilot([], 'padrão'), 'padrão');
});

function resp(status: number, body: string | object): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
}

const MEIO_DIA = Date.parse('2026-12-18T15:00:00.000Z'); // 12h em Brasília

async function preparar(masterOn: boolean) {
  resetMemoryDb();
  limparCacheRadarParaTestes();
  await seedPortalProjectsIfEmpty();
  await updateMasterAutomationControl('owner', { globalEnabled: masterOn, pauseAllExternalApis: false } as any);
  await firestore().collection(COLLECTIONS.socialConnections).doc('yt').set({ id: 'yt', userId: 'owner', companyId: 'proj_oraculos_ts', provider: 'youtube', status: 'connected', accessToken: 'tok_yt', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
}

test('Radar completo com IA: junta as 3 fontes, grava, e os posts usam sozinhos', async () => {
  await preparar(true);
  const urls: string[] = [];
  let promptVisto = '';
  setRadarDepsForTesting({
    fetch: async (url) => {
      urls.push(url);
      if (url.startsWith('https://trends.google.com/')) return resp(200, RSS);
      if (url.includes('q=oraculos')) return resp(200, { items: [{ id: { videoId: 'v1' }, snippet: { title: 'Tarot da semana: o que vem aí', channelTitle: 'Canal' } }] });
      return resp(200, { items: [] });
    },
    searchConsole: (async (o: any) => ({
      configured: true, totalClicks: 0, totalImpressions: 0, averageCtr: 0, averagePosition: 0,
      rows: o.endDate === '2026-12-16' ? [{ keys: ['liturgia diaria hoje'], impressions: 80, clicks: 3, ctr: 0, position: 5 }] : []
    })) as any,
    ai: async (prompt) => {
      promptVisto = prompt;
      const yt = (prompt.match(/\[(yt\d+_1)\][^\n]*Tarot da semana/) || [])[1];
      return JSON.stringify({ oportunidades: [
        { projectId: 'proj_manual_catolico', sinalId: 'gt1', tema: 'Novena de Natal', angulo: 'Guia com a oração de cada dia.', porque: 'O projeto é de orações e liturgia.', forca: 5 },
        { projectId: 'proj_oraculos_ts', sinalId: yt, tema: 'Tarot da semana', angulo: 'Tiragem semanal gratuita.', porque: 'Tarot é o centro do projeto.', forca: 4 }
      ] });
    }
  });
  try {
    const r = await atualizarRadar({ budgetMs: 150_000, nowMs: MEIO_DIA });
    assert.equal(r.ran, true, JSON.stringify(r));
    assert.equal(r.metodo, 'ia');
    assert.ok(urls.some((u) => u === 'https://trends.google.com/trending/rss?geo=BR'));
    const yts = urls.filter((u) => u.startsWith('https://www.googleapis.com/youtube/v3/search?'));
    assert.ok(yts.length >= 7 && yts.length <= 8, String(yts.length));
    assert.ok(yts.every((u) => u.includes('regionCode=BR') && u.includes('publishedAfter=2026-12-11')));
    assert.match(promptVisto, /\[sc1\].*liturgia diaria hoje/);

    const painel = await painelRadar();
    assert.equal(painel.radar.fontes.google_trends, 3);
    assert.equal(painel.radar.fontes.search_console, 1);
    assert.ok(painel.radar.fontes.youtube >= 1);
    assert.equal(painel.radar.data, '2026-12-18');
    assert.ok(painel.radar.oportunidades.some((o: any) => o.projectId === 'proj_oraculos_ts' && o.fonte === 'youtube'));

    // Mesmo dia: não roda de novo.
    urls.length = 0;
    assert.equal((await atualizarRadar({ budgetMs: 150_000, nowMs: MEIO_DIA + 3_600_000 })).reason, 'ja_rodou_hoje');
    assert.equal(urls.length, 0);

    // Aplicação automática.
    limparCacheRadarParaTestes();
    assert.match(await carregarBlocoRadar('proj_manual_catolico'), /Novena de Natal/);
    assert.equal(await carregarBlocoRadar('proj_exu_responde'), '');
    assert.equal(await temaAutopilotComRadar('proj_manual_catolico', 'padrão'), 'Novena de Natal — Guia com a oração de cada dia.');
    assert.equal(await temaAutopilotComRadar('proj_exu_responde', 'padrão'), 'padrão');

    await generatePost({ userId: 'owner', company: { id: 'proj_manual_catolico', name: 'Manual' }, topic: 'oração' });
    await generatePost({ userId: 'owner', company: { id: 'proj_exu_responde', name: 'Exu' }, topic: 'oração' });
    const execs = (await firestore().collection(COLLECTIONS.aiExecutions).get()).docs.map((d: any) => d.data());
    const com = execs.find((e: any) => e.companyId === 'proj_manual_catolico');
    const sem = execs.find((e: any) => e.companyId === 'proj_exu_responde');
    assert.ok(com.promptLength > sem.promptLength + 100, `${com.promptLength} x ${sem.promptLength}`);
  } finally {
    setRadarDepsForTesting({ fetch: null, ai: null, searchConsole: null });
  }
});

test('Botão Mestre desligado: não chama IA e não usa Google Trends', async () => {
  await preparar(false);
  let chamouIA = false;
  setRadarDepsForTesting({
    fetch: async (url) => url.startsWith('https://trends.google.com/') ? resp(200, RSS) : resp(200, { items: [] }),
    searchConsole: (async (o: any) => ({ configured: true, totalClicks: 0, totalImpressions: 0, averageCtr: 0, averagePosition: 0, rows: o.endDate === '2026-12-16' ? [{ keys: ['liturgia diaria completa'], impressions: 50, clicks: 1, ctr: 0, position: 3 }] : [] })) as any,
    ai: async () => { chamouIA = true; return '{}'; }
  });
  try {
    const r = await atualizarRadar({ budgetMs: 150_000, nowMs: MEIO_DIA });
    assert.equal(r.ran, true);
    assert.equal(chamouIA, false);
    assert.equal(r.metodo, 'palavra_chave');
    assert.ok(r.avisos!.some((a) => /Botão Mestre desligado/.test(a)));
    const { radar } = await painelRadar();
    assert.ok(radar.oportunidades.length >= 1);
    assert.ok(radar.oportunidades.every((o: any) => o.fonte !== 'google_trends'));
  } finally {
    setRadarDepsForTesting({ fetch: null, ai: null, searchConsole: null });
  }
});

test('Antes das 7h não roda; fontes fora do ar viram aviso e não quebram', async () => {
  await preparar(true);
  await firestore().collection(COLLECTIONS.socialConnections).doc('yt').delete();
  setRadarDepsForTesting({
    fetch: async () => { throw new Error('rede fora'); },
    searchConsole: (async () => ({ configured: false, rows: [], totalClicks: 0, totalImpressions: 0, averageCtr: 0, averagePosition: 0 })) as any,
    ai: async () => '{"oportunidades":[]}'
  });
  try {
    const cedo = Date.parse('2026-12-18T08:00:00.000Z'); // 5h em Brasília
    assert.equal((await atualizarRadar({ budgetMs: 150_000, nowMs: cedo })).reason, 'antes_das_7h');
    const r = await atualizarRadar({ budgetMs: 150_000, nowMs: MEIO_DIA });
    assert.equal(r.ran, true);
    assert.equal(r.sinais, 0);
    assert.equal(r.oportunidades, 0);
    const avisos = r.avisos!.join(' | ');
    assert.match(avisos, /Google Trends indisponível/);
    assert.match(avisos, /Search Console: .*não configurado/);
    assert.match(avisos, /YouTube não conectado/);
    limparCacheRadarParaTestes();
    assert.equal(await carregarBlocoRadar('proj_manual_catolico'), '');
  } finally {
    setRadarDepsForTesting({ fetch: null, ai: null, searchConsole: null });
  }
});

test('Radar velho (mais de 48 h) não entra nos posts', async () => {
  await preparar(true);
  await firestore().collection(COLLECTIONS.trendRadar).doc('atual').set({
    geradoEm: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    oportunidades: [{ projectId: 'proj_manual_catolico', tema: 'Velho', angulo: 'x', porque: '', forca: 5, sinalId: 'gt1', fonte: 'google_trends', detalhe: '', metodo: 'ia' }]
  });
  limparCacheRadarParaTestes();
  assert.equal(await carregarBlocoRadar('proj_manual_catolico'), '');
});

test('Search Console: propriedade com barra no fim e mensagem clara de permissão', async () => {
  const { defaultSearchConsoleSiteUrl, searchConsoleServiceAccountEmail } = await import('../server/production/googleSearchConsole.js');
  assert.ok(defaultSearchConsoleSiteUrl().endsWith('/'), defaultSearchConsoleSiteUrl());
  // Nos testes não herda a conta do Firebase (só em produção).
  delete process.env.GOOGLE_SEARCH_CONSOLE_CLIENT_EMAIL;
  delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  process.env.FIREBASE_ADMIN_CLIENT_EMAIL = 'firebase-adminsdk@exemplo.iam.gserviceaccount.com';
  try {
    assert.equal(searchConsoleServiceAccountEmail(), '');
  } finally {
    delete process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  }
});

test('YouTube: ignora vídeos em espanhol e os canais do próprio Portal', async () => {
  const { pareceEspanhol } = await import('../server/production/radarCore.js');
  assert.equal(pareceEspanhol('Santo Rosario por los fieles difuntos hoy Miércoles'), true);
  assert.equal(pareceEspanhol('Que es la BRUJERÍA SINIESTRA: Los Secretos de la Magia Oscura'), true);
  assert.equal(pareceEspanhol('História de Maria Padilha 🔥🔥#shorts'), false);
  assert.equal(pareceEspanhol('SÃO CIPRIANO: A HISTÓRIA QUE MUITOS CONHECEM, MAS POUCOS ENTENDEM!'), false);
  assert.equal(pareceEspanhol('Meu marido tem ciúmes do meu Exú? Pode isso?'), false);
  const json = { items: [
    { id: { videoId: 'a' }, snippet: { title: 'Santo Rosario por los fieles difuntos hoy', channelId: 'X', channelTitle: 'Manual De Oraciones' } },
    { id: { videoId: 'b' }, snippet: { title: 'Cansado de respostas automáticas? Consulte um oraculista', channelId: 'MEU_CANAL', channelTitle: 'Portal Vip Brasil' } },
    { id: { videoId: 'c' }, snippet: { title: 'Oração do terço de hoje', channelId: 'Y', channelTitle: 'Canal' } }
  ] };
  const s = lerBuscaYoutube(json, 'p', 'yt1_', ['MEU_CANAL']);
  assert.deepEqual(s.map((x) => x.texto), ['Oração do terço de hoje']);
});

test('Sem IA: frase inteira da palavra-chave vale; palavras genéricas sozinhas não ligam', () => {
  const projetos = [
    { id: 'exu', name: 'Exu Responde', keywords: ['exu responde', 'oraculo exu'] },
    { id: 'padilha', name: 'Maria Padilha', keywords: ['maria padilha', 'oracao maria padilha'] }
  ];
  const sinais: Sinal[] = [
    { id: 'yt1_1', fonte: 'youtube', texto: 'Tata cigano responde dúvidas', detalhe: 'v', projectId: 'exu' },
    { id: 'yt2_1', fonte: 'youtube', texto: 'História de Maria Padilha', detalhe: 'v', projectId: 'padilha' },
    { id: 'yt2_2', fonte: 'youtube', texto: 'Ave Maria cantada', detalhe: 'v', projectId: 'padilha' }
  ];
  const ops = casarPorPalavraChave(sinais, projetos);
  assert.deepEqual(ops.map((o) => o.sinalId), ['yt2_1']);
  assert.match(ops[0].porque, /maria padilha/);
});

test('Resposta da IA cortada no meio: aproveita os itens completos', async () => {
  const { extrairListaIA } = await import('../server/production/radarCore.js');
  const cortada = '```json\n{"oportunidades":[{"projectId":"a","sinalId":"gt1","tema":"T1","angulo":"A1","porque":"P","forca":4},{"projectId":"b","sinalId":"yt2_1","tema":"T2","angulo":"A2","porque":"P","forca":3},{"projectId":"c","sinalId":"yt3_1","tema":"T3","ang';
  const lista = extrairListaIA(cortada)!;
  assert.deepEqual(lista.map((o) => o.sinalId), ['gt1', 'yt2_1']);
  assert.equal(extrairListaIA('{"headline":"x"}'), null);
  assert.deepEqual(extrairListaIA('Aqui está: {"oportunidades":[]} fim'), []);
});
