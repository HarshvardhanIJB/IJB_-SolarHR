import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { COMPUTE_QUEUE, runComputeSweep } from '@solarhr/module-payroll-run';

/** Computes the payroll runs people have asked to compute (WP-33). The payload carries nothing: the runs are read from the database. */
export const PAYROLL_RUN_COMPUTE_QUEUE = COMPUTE_QUEUE;

/**
 * Registers the compute queue. A run is computed by claiming it (queued → running) and working under
 * the session of the person who asked, so the sweep is safe to repeat and to run from several workers.
 * Logs carry counts only, never a name or an amount.
 */
export async function registerPayrollRunJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    /** Also poll for queued runs this often (ms); cron alone has a one-minute floor. */
    pollMs?: number | undefined;
    schedules: { payrollRunCompute?: string } | null;
  },
  timers: { current?: ReturnType<typeof setInterval> | undefined },
): Promise<void> {
  await boss.createQueue(PAYROLL_RUN_COMPUTE_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(PAYROLL_RUN_COMPUTE_QUEUE, async () => {
    const result = await runComputeSweep(deps.db, { now: deps.now() });
    if (result.computed || result.failed) {
      console.info(`[worker] payroll computed=${result.computed} failed=${result.failed}`);
    }
    return result;
  });
  if (deps.pollMs) {
    if (timers.current) clearInterval(timers.current);
    timers.current = setInterval(() => {
      void boss
        .send(PAYROLL_RUN_COMPUTE_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
        .catch(() => undefined);
    }, deps.pollMs);
    timers.current.unref();
  }
  if (deps.schedules) {
    await boss.schedule(PAYROLL_RUN_COMPUTE_QUEUE, deps.schedules.payrollRunCompute ?? '* * * * *');
  }
}
