import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { runPerformanceReminders } from '@solarhr/module-performance';

/** Reminds the people who still owe a step of an open review cycle (WP-50). */
export const PERFORMANCE_REMINDERS_QUEUE = 'performance.reminders';

/**
 * Registers the reminder queue. Each reminder is recorded on the cycle before it is sent, so a repeat
 * run or a second worker sends nothing twice. Logs carry counts, never names or what anyone wrote.
 */
export async function registerPerformanceJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { performanceReminders?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(PERFORMANCE_REMINDERS_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(PERFORMANCE_REMINDERS_QUEUE, async () => {
    const result = await runPerformanceReminders(deps.db, { now: deps.now() });
    if (result.sent) console.info(`[worker] performance reminders sent=${result.sent}`);
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(
      PERFORMANCE_REMINDERS_QUEUE,
      deps.schedules.performanceReminders ?? '10 5 * * *',
    );
  }
}
