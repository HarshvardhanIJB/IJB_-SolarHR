import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import {
  runAbsenceNotices,
  runExitLetters,
  runOffboardingDaily,
} from '@solarhr/module-offboarding';

/** Moves exits past their last working day to "left", ends access when due, proposes cases. */
export const OFFBOARDING_DAILY_QUEUE = 'offboarding.daily';
/** Makes exit letters and asks the signatory, and makes the letters of absence notices. */
export const OFFBOARDING_LETTERS_QUEUE = 'offboarding.letters';

/** Every sweep is idempotent and takes the time as an argument. Logs carry counts, never names. */
export async function registerOffboardingJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    schedules: { offboardingDaily?: string; offboardingLetters?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(OFFBOARDING_DAILY_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(OFFBOARDING_DAILY_QUEUE, async () => {
    const result = await runOffboardingDaily(deps.db, { now: deps.now() });
    if (result.left || result.reinstated || result.disabled || result.proposed || result.failed) {
      console.info(
        `[worker] offboarding left=${result.left} reinstated=${result.reinstated} disabled=${result.disabled} proposed=${result.proposed} failed=${result.failed}`,
      );
    }
    return result;
  });

  const renderer = deps.renderer;
  if (renderer) {
    await boss.createQueue(OFFBOARDING_LETTERS_QUEUE, { policy: 'stately', retryLimit: 1 });
    await boss.work(OFFBOARDING_LETTERS_QUEUE, async () => {
      const result = await runExitLetters(deps.db, { renderer, now: deps.now });
      if (result.ready || result.failed) {
        console.info(
          `[worker] exit letters ready=${result.ready} waiting=${result.waiting} failed=${result.failed}`,
        );
      }
      const notices = await runAbsenceNotices(deps.db, { renderer, now: deps.now });
      if (notices.ready || notices.failed) {
        console.info(
          `[worker] absence notices ready=${notices.ready} waiting=${notices.waiting} failed=${notices.failed}`,
        );
      }
      return result;
    });
  }

  if (deps.schedules) {
    // "The day after the last working day" is a whole day in the organisation's zone: hourly is plenty.
    await boss.schedule(OFFBOARDING_DAILY_QUEUE, deps.schedules.offboardingDaily ?? '25 * * * *');
    if (renderer)
      await boss.schedule(
        OFFBOARDING_LETTERS_QUEUE,
        deps.schedules.offboardingLetters ?? '* * * * *',
      );
  }
}
