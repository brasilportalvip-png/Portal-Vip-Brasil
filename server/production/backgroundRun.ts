/**
 * Resposta rápida para agendadores externos (cron-job.org espera no máximo 30 s).
 *
 * Com `?rapido=1`, a rota responde 202 na hora e continua o trabalho depois da resposta,
 * usando o `waitUntil` que a Vercel oferece a cada função (mesmo mecanismo do pacote
 * @vercel/functions). A função continua viva até terminar, dentro do maxDuration (300 s).
 * Sem `waitUntil` (rodando fora da Vercel), o trabalho roda normalmente e a resposta sai no fim.
 */
const VERCEL_REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

export type WaitUntil = (promise: Promise<unknown>) => void;

export function vercelWaitUntil(): WaitUntil | null {
  try {
    const holder = (globalThis as any)[VERCEL_REQUEST_CONTEXT];
    const ctx = typeof holder?.get === 'function' ? holder.get() : null;
    if (ctx && typeof ctx.waitUntil === 'function') return (p) => ctx.waitUntil(p);
  } catch {
    // sem contexto da Vercel: segue no modo normal
  }
  return null;
}

export function wantsQuickAck(query: unknown, headers: Record<string, unknown> = {}): boolean {
  const q = (query && typeof query === 'object' ? query : {}) as Record<string, unknown>;
  const flag = String(q.rapido ?? headers['x-resposta-rapida'] ?? '').trim().toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'sim';
}

/**
 * Roda `work` em segundo plano quando possível. Devolve true se a resposta já pode sair
 * (trabalho entregue ao waitUntil) e false se quem chamou deve esperar o trabalho.
 */
export function runInBackground(work: () => Promise<unknown>, label: string, waitUntil: WaitUntil | null = vercelWaitUntil()): boolean {
  if (!waitUntil) return false;
  const promise = Promise.resolve()
    .then(work)
    .catch((error) => console.error(`[${label}] Falha no trabalho em segundo plano:`, error));
  waitUntil(promise);
  return true;
}
