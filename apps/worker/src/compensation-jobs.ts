import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { runRevisionLetters } from '@solarhr/module-compensation';

/** Makes the letters of approved pay revisions and asks the person to sign. */
export const REVISION_LETTERS_QUEUE = 'compensation.revision-letters';

/** The sweep is idempotent and takes the time as an argument. Logs carry counts, never names. */
export async function registerCompensationJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    schedules: { revisionLetters?: string } | null;
  },
): Promise<void> {
  const renderer = deps.renderer;
  if (!renderer) return;
  await boss.createQueue(REVISION_LETTERS_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(REVISION_LETTERS_QUEUE, async () => {
    const result = await runRevisionLetters(deps.db, { renderer, now: deps.now });
    if (result.ready || result.failed) {
      console.info(
        `[worker] revision letters ready=${result.ready} waiting=${result.waiting} failed=${result.failed}`,
      );
    }
    return result;
  });
  if (deps.schedules)
    await boss.schedule(REVISION_LETTERS_QUEUE, deps.schedules.revisionLetters ?? '* * * * *');
}
