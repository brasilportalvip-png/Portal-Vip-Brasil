/**
 * Automação (27/11/2026): disparo externo de 5 em 5 minutos (cron-job.org) e repescagem do blog diário.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetMemoryDb, firestore, COLLECTIONS } from '../server/production/store.js';
import { seedPortalProjectsIfEmpty } from '../server/production/almaPortfolio.js';
import { updateMasterAutomationControl } from '../server/production/automationGate.js';
import { runInBackground, vercelWaitUntil, wantsQuickAck } from '../server/production/backgroundRun.js';

test('Resposta rápida: só com ?rapido=1 e só quando a Vercel oferece o waitUntil', async () => {
  assert.equal(wantsQuickAck({ rapido: '1' }), true);
  assert.equal(wantsQuickAck({ rapido: 'sim' }), true);
  assert.equal(wantsQuickAck({}), false);
  assert.equal(wantsQuickAck({}, { 'x-resposta-rapida': 'true' }), true);
  assert.equal(wantsQuickAck({ rapido: '0' }), false);

  // Fora da Vercel não há contexto: quem chamou espera o trabalho (comportamento antigo).
  assert.equal(vercelWaitUntil(), null);
  let ran = false;
  assert.equal(runInBackground(async () => { ran = true; }, 'teste', null), false);
  assert.equal(ran, false, 'sem waitUntil não roda escondido');

  // Com o contexto da Vercel, o trabalho é entregue ao waitUntil e a resposta pode sair na hora.
  const entregues: Promise<unknown>[] = [];
  const sym = Symbol.for('@vercel/request-context');
  (globalThis as any)[sym] = { get: () => ({ waitUntil: (p: Promise<unknown>) => entregues.push(p) }) };
  try {
    const wu = vercelWaitUntil();
    assert.ok(wu);
    assert.equal(runInBackground(async () => { ran = true; }, 'teste', wu), true);
    await Promise.all(entregues);
    assert.equal(ran, true);
    // Erro no trabalho em segundo plano não derruba nada (fica no log).
    assert.equal(runInBackground(async () => { throw new Error('falhou'); }, 'teste', wu), true);
    await Promise.all(entregues);
  } finally {
    delete (globalThis as any)[sym];
  }
});

test('Rotas do cron aceitam ?rapido=1 e o worker de 5 min roda Autopilot, divulgação e blog nessa ordem', () => {
  const router = readFileSync('server/production/router.ts', 'utf8');
  const cycle = router.slice(router.indexOf('async function runSocialPublicationsCycle'), router.indexOf("router.post('/cron/social-publications'"));
  const ordem = ['runSocialPublicationWorker(', 'runHourlyAutopilot(', 'runDailyMarketingCatchUp(', 'runDailyBlogCatchUp('].map((f) => cycle.indexOf(f));
  assert.ok(ordem.every((i) => i > 0), 'todas as etapas presentes');
  assert.deepEqual([...ordem].sort((a, b) => a - b), ordem, 'ordem: publicar, Autopilot, divulgação, blog');
  const social = router.slice(router.indexOf("router.post('/cron/social-publications'"));
  assert.match(social.slice(0, 800), /wantsQuickAck\(req\.query/);
  assert.match(social.slice(0, 800), /status\(202\)/);
  const video = router.slice(router.indexOf("router.post('/cron/video-retries'"));
  assert.match(video.slice(0, 900), /wantsQuickAck\(req\.query/);
});

test('Repescagem do blog: das 10h às 23h, com tempo, gera o que faltou e marca o dia como concluído', async () => {
  const { runDailyBlogCatchUp, dailyBlogDoneId } = await import('../server/production/blogEngine.js');
  resetMemoryDb();
  await seedPortalProjectsIfEmpty();
  await updateMasterAutomationControl('test_user_admin', { globalEnabled: true, pauseAllExternalApis: false } as any);
  const at = (iso: string) => Date.parse(iso);
  assert.equal((await runDailyBlogCatchUp({ budgetMs: 240_000, nowMs: at('2026-11-18T11:00:00Z') })).reason, 'fora_do_horario', '8h de Brasília');
  assert.equal((await runDailyBlogCatchUp({ budgetMs: 240_000, nowMs: at('2026-11-19T02:30:00Z') })).reason, 'fora_do_horario', '23h30 de Brasília');
  assert.equal((await runDailyBlogCatchUp({ budgetMs: 120_000, nowMs: at('2026-11-18T14:00:00Z') })).reason, 'sem_tempo_neste_ciclo');

  const first = await runDailyBlogCatchUp({ budgetMs: 240_000, nowMs: at('2026-11-18T14:00:00Z'), userId: 'test_user_admin' });
  assert.equal(first.ran, true);
  assert.ok((first.totalProjects || 0) >= 7);
  assert.equal(first.failedCount, 0);
  assert.equal(first.done, true);
  const marker = await firestore().collection(COLLECTIONS.systemSettings).doc(dailyBlogDoneId('2026-11-18')).get();
  assert.equal(marker.exists, true);

  const second = await runDailyBlogCatchUp({ budgetMs: 240_000, nowMs: at('2026-11-18T14:05:00Z'), userId: 'test_user_admin' });
  assert.equal(second.reason, 'ja_concluido_hoje', 'não relê os projetos a cada 5 minutos');
});
