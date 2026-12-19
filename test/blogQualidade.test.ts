import test from 'node:test';
import assert from 'node:assert/strict';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import {
  assuntoDoProjeto, assuntoDoTexto, corrigirArtigoParaExibicao, cortarEmPalavra, donoDoAssunto, semelhanca, temaRepetido, type ProjetoBlog
} from '../server/production/blogQualidade.js';
import { createPortalProjectInDb, seedPortalProjectsIfEmpty, listAllPortalProjectsFromDb } from '../server/production/almaPortfolio.js';
import { renderPublicPage } from '../server/production/publicPages.js';

const MANUAL: ProjetoBlog = { id: 'proj_manual_catolico', name: 'Manual Católico', slug: 'manual-catolico', segment: 'Guia do Cristão, Liturgia & Novenas', keywords: ['manual catolico', 'liturgia diaria'], websiteUrl: 'https://manual-catolico.vercel.app/', playStoreUrl: 'https://play.google.com/store/apps/details?id=br.com.manualcatolico.app' };
const PORTAL: ProjetoBlog = { id: 'proj_portal', name: 'Portal Vip Brasil', slug: 'portal-vip-brasil', segment: 'Central de marketing e vitrine de aplicativos', keywords: ['vitrine de aplicativos', 'portal vip brasil'], websiteUrl: 'https://portal-vip-brasil.vercel.app/', playStoreUrl: 'https://play.google.com/store/apps/details?id=com.portalvipbrasil.app' };
const ORACULOS: ProjetoBlog = { id: 'proj_oraculos_ts', name: 'Oráculos', slug: 'oraculos', segment: 'Tarot e baralho cigano', keywords: ['tarot online', 'baralho cigano'] };
const BRUXO: ProjetoBlog = { id: 'proj_bruxo', name: 'Bruxo São Cipriano Oráculos', slug: 'bruxo', segment: 'Oráculos de São Cipriano', keywords: ['tarot cipriano'] };
const PROJETOS = [MANUAL, PORTAL, ORACULOS, BRUXO];

test('Assunto do texto e dono do assunto (só quando há um único dono)', () => {
  assert.equal(assuntoDoTexto('App Católico com Liturgia Diária: Como Escolher o Melhor'), 'catolico');
  assert.equal(assuntoDoTexto('Tarô do amor online'), 'tarot_oraculos');
  assert.equal(assuntoDoTexto('Como Chamar Motoboy por Aplicativo'), 'mobilidade');
  assert.equal(assuntoDoTexto('Consulta Espiritual Confiável'), null);
  assert.equal(assuntoDoProjeto(MANUAL), 'catolico');
  assert.equal(donoDoAssunto('catolico', PROJETOS)?.id, 'proj_manual_catolico');
  assert.equal(donoDoAssunto('tarot_oraculos', PROJETOS), null, 'dois projetos de tarot: ninguém é dono único');
});

const ARTIGO_CATOLICO = {
  title: 'App Católico com Liturgia Diária: Como Escolher o Melhor', primaryKeyword: 'app catolico liturgia diaria',
  relatedProjectId: 'proj_portal', relatedProjectName: 'Portal Vip Brasil', relatedProjectUrl: PORTAL.websiteUrl, relatedPlayStoreUrl: PORTAL.playStoreUrl,
  introduction: 'O Manual Católico ajuda.', callToAction: `Baixe: ${PORTAL.playStoreUrl}`,
  sections: [{ h2: 'Por quê', content: `Instale ${PORTAL.playStoreUrl} hoje.`, h3s: [{ h3: 'x', content: `App: ${PORTAL.playStoreUrl}` }] }],
  faqSection: [{ question: 'Onde baixar?', answer: `Na Play Store: ${PORTAL.playStoreUrl}` }],
  internalLinks: [
    { label: 'Conheça Portal Vip Brasil na Vitrine', url: '/vitrine/portal-vip-brasil' },
    { label: 'Tarô do amor online', url: '/blog/taro-amor' },
    { label: 'Novena de Natal: oração de cada dia', url: '/blog/novena-natal' },
    { label: 'Consulta Espiritual Confiável', url: '/blog/consulta' }
  ]
};

test('Artigo católico escrito pelo Portal passa a apontar para o Manual Católico e troca o app errado', () => {
  const c = corrigirArtigoParaExibicao(ARTIGO_CATOLICO, PROJETOS);
  assert.equal(c.relatedProjectId, 'proj_manual_catolico');
  assert.equal(c.relatedPlayStoreUrl, MANUAL.playStoreUrl);
  const texto = JSON.stringify([c.callToAction, c.sections, c.faqSection]);
  assert.ok(!texto.includes('com.portalvipbrasil.app'), 'nenhum link do app do Portal sobra no texto');
  assert.ok(texto.includes('br.com.manualcatolico.app'));
  assert.deepEqual(c.internalLinks!.map((l: any) => l.url), ['/vitrine/manual-catolico', 'https://manual-catolico.vercel.app/', '/blog/novena-natal', '/blog/consulta']);
  assert.equal(ARTIGO_CATOLICO.relatedProjectId, 'proj_portal', 'não altera o original');
});

test('Artigo do próprio assunto do projeto não muda; relacionados de outro assunto saem', () => {
  const art = { ...ARTIGO_CATOLICO, relatedProjectId: 'proj_manual_catolico', relatedPlayStoreUrl: MANUAL.playStoreUrl };
  const c = corrigirArtigoParaExibicao(art, PROJETOS);
  assert.equal(c.relatedProjectId, 'proj_manual_catolico');
  assert.deepEqual(c.internalLinks!.map((l: any) => l.url), ['/vitrine/portal-vip-brasil', '/blog/novena-natal', '/blog/consulta']);
  // Assunto de tarot tem 2 donos: o projeto nunca é trocado, só os relacionados são filtrados.
  const tarot = { title: 'Tiragem de Tarot Online', relatedProjectId: 'proj_portal', relatedPlayStoreUrl: PORTAL.playStoreUrl, internalLinks: [{ label: 'Novena', url: '/blog/novena' }] };
  const t = corrigirArtigoParaExibicao(tarot, PROJETOS);
  assert.equal(t.relatedProjectId, 'proj_portal');
  assert.deepEqual(t.internalLinks, []);
});

test('Tema repetido: título quase igual ou mesma palavra-chave', () => {
  const passados = [
    { title: 'Tarot do Amor Online: Como Funciona e Revela Seus Sentimentos', primaryKeyword: 'tarot do amor online' },
    { title: 'Meu Ex Vai Voltar Tarot: Guia Completo Para Entender as Cartas', primaryKeyword: 'meu ex vai voltar tarot' }
  ];
  assert.equal(temaRepetido({ topic: 'Tarot do Amor Online Funciona? Entenda', primaryKeyword: 'tarot do amor online' }, passados), true);
  assert.equal(temaRepetido({ topic: 'Meu ex vai voltar? O que o tarot diz sobre as cartas', primaryKeyword: 'ex voltar cartas' }, passados), true);
  assert.equal(temaRepetido({ topic: 'Baralho cigano para iniciantes: significado das 36 cartas', primaryKeyword: 'baralho cigano iniciantes' }, passados), false);
  assert.ok(semelhanca('Como Vender na Hotmart Sem Anúncio', 'Tiragem de Tarot Online') === 0);
});

test('Descrição cortada em palavra inteira, com reticências', () => {
  const longa = 'O Froc Sobrenatural Caça Fantasma transforma seu celular em um kit completo de investigação paranormal com espectrograma em tempo real, gravador de EVP e muito mais recursos';
  const d = cortarEmPalavra(longa, 160);
  assert.ok(d.length <= 160, String(d.length));
  assert.ok(d.endsWith('…'));
  assert.ok(!/\btem…$/.test(d) && !/\s…$/.test(d), d);
  assert.equal(cortarEmPalavra('Curta.', 160), 'Curta.');
});

test('Página pública do artigo (SSR) já sai com o app e a vitrine certos', async () => {
  resetMemoryDb();
  await seedPortalProjectsIfEmpty();
  const portal = await createPortalProjectInDb({ name: 'Portal Vip Brasil Hub', websiteUrl: 'https://portal-vip-brasil.vercel.app/', playStoreUrl: 'https://play.google.com/store/apps/details?id=com.portalvipbrasil.app', segment: 'Central de marketing e vitrine de aplicativos', keywords: ['vitrine de aplicativos'] } as any);
  const manual = (await listAllPortalProjectsFromDb()).find((p: any) => p.id === 'proj_manual_catolico')!;
  await firestore().collection(COLLECTIONS.blogArticles).doc('a1').set({
    ...ARTIGO_CATOLICO, id: 'a1', slug: 'app-catolico-liturgia', status: 'published', relatedProjectId: portal.id,
    relatedPlayStoreUrl: portal.playStoreUrl, metaDescription: 'Como escolher um app católico.', publishedAt: '2026-12-10T00:00:00Z'
  });
  const page = await renderPublicPage('/blog/app-catolico-liturgia');
  assert.equal(page.status, 200);
  assert.ok(page.html.includes('/vitrine/' + manual.slug), 'link da vitrine do Manual Católico');
  assert.ok(!page.html.includes('/blog/taro-amor'), 'relacionado de tarot removido');
});

test('Página inicial (SSR): resumo dos projetos termina em palavra inteira', async () => {
  resetMemoryDb();
  await seedPortalProjectsIfEmpty();
  const page = await renderPublicPage('/');
  assert.equal(page.status, 200);
  const itens = [...page.html.matchAll(/<\/strong><\/a> — ([^<]*)<\/li>/g)].map((m) => m[1]);
  assert.ok(itens.length >= 5, String(itens.length));
  for (const t of itens) {
    const limpo = t.replace(/&[a-z#0-9]+;/g, 'x');
    assert.ok(limpo.length <= 160, t);
    assert.ok(t.endsWith('…') || /[.!?)]$/.test(t) || t.length < 150, `cortado no meio: ${t}`);
  }
});
