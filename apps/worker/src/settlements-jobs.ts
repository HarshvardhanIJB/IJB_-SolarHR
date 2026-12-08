import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { STATEMENT_QUEUE, runStatementSweep } from '@solarhr/module-settlements';

/** Makes the final settlement statements (WP-37). The payload carries nothing: queued statements are read from the database. */
export const SETTLEMENTS_STATEMENT_QUEUE = STATEMENT_QUEUE;

/**
 * Registers the statement queue. A statement is claimed by its `queued` state, so a repeat or a
 * second worker is harmless. Logs carry counts only. Without a renderer the statements wait.
 */
export async function registerSettlementsJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    renderer?: PdfRenderer | undefined;
    schedules: { settlementStatements?: string } | null;
  },
): Promise<void> {
  if (!deps.renderer) return;
  const renderer = deps.renderer;
  await boss.createQueue(SETTLEMENTS_STATEMENT_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(SETTLEMENTS_STATEMENT_QUEUE, async () => {
    const result = await runStatementSweep(deps.db, { renderer });
    if (result.rendered || result.failed) {
      console.info(
        `[worker] settlement statements rendered=${result.rendered} failed=${result.failed}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(
      SETTLEMENTS_STATEMENT_QUEUE,
      deps.schedules.settlementStatements ?? '* * * * *',
    );
  }
}
