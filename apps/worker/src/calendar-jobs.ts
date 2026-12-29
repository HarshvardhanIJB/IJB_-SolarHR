import type { PgBoss } from 'pg-boss';
import {
  errorLabel,
  runCalendarSync,
  type CalendarSources,
  type CalendarWriter,
} from '@solarhr/core';
import type { Database } from '@solarhr/db';
import { holidaysOfPerson, listLeaveRequests } from '@solarhr/module-leave';
import { listMyInterviews } from '@solarhr/module-recruitment';

/** Keeps people's Microsoft 365 calendars in step (leave, interviews, training, holidays). */
export const CALENDAR_SYNC_QUEUE = 'calendar.sync';

/** The same three lists the calendar address is made of (apps/web). */
export const calendarSources: CalendarSources = {
  listLeaveRequests,
  holidaysOfPerson,
  listMyInterviews,
};

/**
 * Registers the queue. One run at a time; each entry is claimed before anything leaves, so a
 * repeat is harmless. Logs carry counts only.
 */
export async function registerCalendarJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    /** Null on a real site that is not set up: entries are queued and wait. */
    writer: CalendarWriter | null;
    schedules: { calendarSync?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(CALENDAR_SYNC_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(CALENDAR_SYNC_QUEUE, async () => {
    const result = await runCalendarSync(deps.db, {
      writer: deps.writer,
      sources: calendarSources,
      now: deps.now,
    }).catch((error: unknown) => {
      console.error(`[worker] calendar run failed: ${errorLabel(error)}`);
      throw error;
    });
    if (result.written || result.removed || result.failed || result.skipped) {
      console.info(
        `[worker] calendar written=${result.written} removed=${result.removed} failed=${result.failed} skipped=${result.skipped}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(CALENDAR_SYNC_QUEUE, deps.schedules.calendarSync ?? '* * * * *');
  }
}
