import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { sweepAbandonedBatches } from '@solarhr/module-go-live';

/** Blanks the sealed rows of go-live files that were uploaded and never sent (WP-64). */
export const GO_LIVE_SWEEP_QUEUE = 'go-live.sweep';

export async function registerGoLiveJobs(
  boss: PgBoss,
  deps: { db: Database; now: () => Date; schedules: { goLiveSweep?: string } | null },
): Promise<void> {
  await boss.createQueue(GO_LIVE_SWEEP_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(GO_LIVE_SWEEP_QUEUE, async () => {
    const swept = await sweepAbandonedBatches(deps.db, { now: deps.now() });
    console.info(`[worker] go-live sweep swept=${swept}`);
    return { swept };
  });
  if (deps.schedules) {
    await boss.schedule(GO_LIVE_SWEEP_QUEUE, deps.schedules.goLiveSweep ?? '40 21 * * *');
  }
}
