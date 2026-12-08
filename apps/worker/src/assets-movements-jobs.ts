import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { runAssetReminders } from '@solarhr/module-assets';
import { runDueMovements, runMovementLetters } from '@solarhr/module-movements';

/** Warranty and replacement reminders. */
export const ASSET_REMINDERS_QUEUE = 'assets.reminders';
/** Applies approved moves whose day has come. */
export const MOVEMENTS_APPLY_QUEUE = 'movements.apply';
/** Makes the letters of applied moves. */
export const MOVEMENTS_LETTERS_QUEUE = 'movements.letters';

/** Every sweep is idempotent and takes the time as an argument. Logs carry counts, never names. */
export async function registerAssetAndMovementJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    /** Also look for letters to make this often (ms); cron alone has a one-minute floor. */
    pollMs?: number | undefined;
    schedules: { assetReminders?: string; movementsApply?: string; movementsLetters?: string } | null;
  },
  timers: { current?: ReturnType<typeof setInterval> | undefined },
): Promise<void> {
  await boss.createQueue(ASSET_REMINDERS_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(ASSET_REMINDERS_QUEUE, async () => {
    const result = await runAssetReminders(deps.db, { now: deps.now() });
    if (result.warranty || result.replacement || result.errors) {
      console.info(
        `[worker] asset reminders warranty=${result.warranty} replacement=${result.replacement} errors=${result.errors}`,
      );
    }
    return result;
  });

  await boss.createQueue(MOVEMENTS_APPLY_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(MOVEMENTS_APPLY_QUEUE, async () => {
    const result = await runDueMovements(deps.db, { now: deps.now() });
    if (result.applied || result.failed) {
      console.info(`[worker] movements applied=${result.applied} failed=${result.failed}`);
    }
    return result;
  });

  const renderer = deps.renderer;
  if (renderer) {
    await boss.createQueue(MOVEMENTS_LETTERS_QUEUE, { policy: 'stately', retryLimit: 1 });
    await boss.work(MOVEMENTS_LETTERS_QUEUE, async () => {
      const result = await runMovementLetters(deps.db, { renderer, now: deps.now });
      if (result.ready || result.failed) {
        console.info(
          `[worker] movement letters ready=${result.ready} waiting=${result.waiting} failed=${result.failed}`,
        );
      }
      return result;
    });
    if (deps.pollMs) {
      if (timers.current) clearInterval(timers.current);
      timers.current = setInterval(() => {
        void boss
          .send(MOVEMENTS_LETTERS_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
          .catch(() => undefined);
      }, deps.pollMs);
      timers.current.unref();
    }
  }

  if (deps.schedules) {
    // Due dates are whole days in the organisation's zone, so a few runs an hour are plenty.
    await boss.schedule(MOVEMENTS_APPLY_QUEUE, deps.schedules.movementsApply ?? '*/15 * * * *');
    await boss.schedule(ASSET_REMINDERS_QUEUE, deps.schedules.assetReminders ?? '50 * * * *');
    if (renderer)
      await boss.schedule(
        MOVEMENTS_LETTERS_QUEUE,
        deps.schedules.movementsLetters ?? '* * * * *',
      );
  }
}
