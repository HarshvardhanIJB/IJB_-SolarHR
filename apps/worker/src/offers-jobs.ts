import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { runLetterSweep, runOfferSweep } from '@solarhr/module-offers';

/** Makes the PDF of every approved offer version and appointment letter (OFR-04, OFR-07). */
export const OFFERS_LETTER_QUEUE = 'offers.letters';
/** Expires offers past their validity date and sends the reminders that are due (OFR-06). */
export const OFFERS_SWEEP_QUEUE = 'offers.sweep';

/**
 * Registers the offers queues and their schedules. Logs carry counts, never names or amounts. Both
 * sweeps are idempotent and take the time as an argument, so a re-run or a late run is harmless.
 */
export async function registerOffersJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    /** Also poll for approved letters this often (ms); cron alone has a one-minute floor. */
    letterPollMs?: number | undefined;
    schedules: { offersLetters?: string; offersSweep?: string } | null;
  },
  timers: { current?: ReturnType<typeof setInterval> | undefined },
): Promise<void> {
  const renderer = deps.renderer;
  if (renderer) {
    await boss.createQueue(OFFERS_LETTER_QUEUE, { policy: 'stately', retryLimit: 1 });
    await boss.work(OFFERS_LETTER_QUEUE, async () => {
      const result = await runLetterSweep(deps.db, { renderer, now: deps.now });
      if (result.ready || result.failed) {
        console.info(`[worker] offer letters ready=${result.ready} failed=${result.failed}`);
      }
      return result;
    });
    if (deps.letterPollMs) {
      if (timers.current) clearInterval(timers.current);
      timers.current = setInterval(() => {
        void boss
          .send(OFFERS_LETTER_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
          .catch(() => undefined);
      }, deps.letterPollMs);
      timers.current.unref();
    }
  }
  await boss.createQueue(OFFERS_SWEEP_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(OFFERS_SWEEP_QUEUE, async () => {
    const result = await runOfferSweep(deps.db, { now: deps.now() });
    if (result.expired || result.reminded || result.errors) {
      console.info(
        `[worker] offers sweep expired=${result.expired} reminded=${result.reminded} errors=${result.errors}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    if (renderer) {
      await boss.schedule(OFFERS_LETTER_QUEUE, deps.schedules.offersLetters ?? '* * * * *');
    }
    // Every hour: the validity date is a whole day, and a late run is harmless.
    await boss.schedule(OFFERS_SWEEP_QUEUE, deps.schedules.offersSweep ?? '10 * * * *');
  }
}
