import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { runEngagementJobs } from '@solarhr/module-engagement';

/** Surveys open, close and come round; announcements go out; who owes something is reminded (WP-51). */
export const ENGAGEMENT_QUEUE = 'engagement.calendar';

/**
 * Registers the queue. Each step is recorded before the next run looks, so a repeat or a second
 * worker sends nothing twice. Logs carry counts, never names or answers.
 */
export async function registerEngagementJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { engagementHourly?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(ENGAGEMENT_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(ENGAGEMENT_QUEUE, async () => {
    const result = await runEngagementJobs(deps.db, { now: deps.now() });
    if (result.opened || result.asked || result.reminded) {
      console.info(
        `[worker] engagement opened=${result.opened} asked=${result.asked} reminded=${result.reminded}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(ENGAGEMENT_QUEUE, deps.schedules.engagementHourly ?? '20 * * * *');
  }
}
