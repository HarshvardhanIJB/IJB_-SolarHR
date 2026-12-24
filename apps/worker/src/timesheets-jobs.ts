import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { runTimesheetReminders } from '@solarhr/module-timesheets';

/** Reminds those who have not sent last week's timesheet, and whoever holds a waiting one. */
export const TIMESHEET_REMINDER_QUEUE = 'timesheets.reminders';

/**
 * Registers the reminder queue and its schedule. Importing the module also registers the approval
 * entity, so an escalation in this process finds it. Logs carry counts only; the job is idempotent.
 */
export async function registerTimesheetJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { timesheetReminders?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(TIMESHEET_REMINDER_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(TIMESHEET_REMINDER_QUEUE, async () => {
    const result = await runTimesheetReminders(deps.db, { now: deps.now() });
    if (result.notSubmitted || result.waiting || result.errors) {
      console.info(
        `[worker] timesheets missing=${result.notSubmitted} closed=${result.closed} waiting=${result.waiting} errors=${result.errors}`,
      );
    }
    if (result.failed.length > 0) {
      console.error(`[worker] timesheets failed: ${result.failed.join(' ')}`);
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(
      TIMESHEET_REMINDER_QUEUE,
      deps.schedules.timesheetReminders ?? '45 3 * * *',
    );
  }
}
