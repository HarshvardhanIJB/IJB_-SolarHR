import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { runStatements } from '@solarhr/module-incentives';

/** Makes the statement documents of paid incentive cycles and files them on each person. */
export const INCENTIVE_STATEMENTS_QUEUE = 'incentives.statements';

/** The sweep is idempotent and takes the time as an argument. Logs carry counts, never names. */
export async function registerIncentivesJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    schedules: { incentiveStatements?: string } | null;
  },
): Promise<void> {
  const renderer = deps.renderer;
  if (!renderer) return;
  await boss.createQueue(INCENTIVE_STATEMENTS_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(INCENTIVE_STATEMENTS_QUEUE, async () => {
    const result = await runStatements(deps.db, { renderer, now: deps.now });
    if (result.ready || result.failed) {
      console.info(
        `[worker] incentive statements ready=${result.ready} waiting=${result.waiting} failed=${result.failed}`,
      );
    }
    return result;
  });
  if (deps.schedules)
    await boss.schedule(
      INCENTIVE_STATEMENTS_QUEUE,
      deps.schedules.incentiveStatements ?? '* * * * *',
    );
}
