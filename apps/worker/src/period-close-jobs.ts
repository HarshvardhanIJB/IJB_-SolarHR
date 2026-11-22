import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { runReminderJob } from '@solarhr/module-period-close';

/** Reminds managers who have not confirmed their team's attendance as the cut-off nears (ATT-06). */
export const PERIOD_CLOSE_REMINDER_QUEUE = 'period-close.reminders';

/**
 * Registers the reminder queue and its schedule. Importing the module also registers the period lock
 * with attendance, so the nightly recompute in this process never changes a closed day. Logs carry
 * counts only. The job is idempotent (one row per period, manager and interval) and takes the time
 * as an argument.
 */
export async function registerPeriodCloseJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { periodCloseReminders?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(PERIOD_CLOSE_REMINDER_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(PERIOD_CLOSE_REMINDER_QUEUE, async () => {
    const result = await runReminderJob(deps.db, { now: deps.now() });
    if (result.reminded || result.errors) {
      console.info(`[worker] period close reminded=${result.reminded} errors=${result.errors}`);
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(
      PERIOD_CLOSE_REMINDER_QUEUE,
      deps.schedules.periodCloseReminders ?? '30 3 * * *',
    );
  }
}
