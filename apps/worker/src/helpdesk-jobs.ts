import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { runConfidentialSweep } from '@solarhr/module-helpdesk';

/** Escalates a late stage of a grievance or a harassment complaint to the committee's presiding member (WP-53). */
export const HELPDESK_SWEEP_QUEUE = 'helpdesk.confidential-sweep';

/**
 * One sweep a day. A late stage is escalated once; the notification says only that there is an update
 * in a confidential matter. Logs carry a count, never a name, a reference or a stage.
 */
export async function registerHelpdeskJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { helpdeskSweep?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(HELPDESK_SWEEP_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(HELPDESK_SWEEP_QUEUE, async () => {
    const result = await runConfidentialSweep(deps.db, { now: deps.now() });
    if (result.escalated) console.info(`[worker] confidential sweep escalated=${result.escalated}`);
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(HELPDESK_SWEEP_QUEUE, deps.schedules.helpdeskSweep ?? '20 5 * * *');
  }
}
