import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { clearanceView, listClearances, outstandingAssets } from '@solarhr/module-assets';
import { registerHandoverSource } from '@solarhr/module-joining';
import { runFollowSweep, runFormSweep } from '@solarhr/module-onboarding';

/** Makes the PDF of every statutory declaration a candidate is about to sign (ONB-04). */
// What the handover form reads of the assets module, as in the web app: a page drawn in a job must
// show what the screen shows.
registerHandoverSource({
  outstanding: outstandingAssets,
  clearance: clearanceView,
  leaving: listClearances,
});

export const ONBOARDING_FORMS_QUEUE = 'onboarding.forms';
/** Reminds the candidate and HR before a promised document is due (ONB-02). */
export const ONBOARDING_FOLLOW_QUEUE = 'onboarding.follow';

/**
 * Registers the onboarding queues and their schedules. Logs carry counts, never names. Both sweeps
 * are idempotent and take the time as an argument, so a re-run or a late run is harmless.
 */
export async function registerOnboardingJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    /** Also poll for new forms this often (ms); cron alone has a one-minute floor. */
    formPollMs?: number | undefined;
    schedules: { onboardingForms?: string; onboardingFollow?: string } | null;
  },
  timers: { current?: ReturnType<typeof setInterval> | undefined },
): Promise<void> {
  const renderer = deps.renderer;
  if (renderer) {
    await boss.createQueue(ONBOARDING_FORMS_QUEUE, { policy: 'stately', retryLimit: 1 });
    await boss.work(ONBOARDING_FORMS_QUEUE, async () => {
      const result = await runFormSweep(deps.db, { renderer, now: deps.now });
      if (result.ready || result.failed) {
        console.info(`[worker] onboarding forms ready=${result.ready} failed=${result.failed}`);
      }
      return result;
    });
    if (deps.formPollMs) {
      if (timers.current) clearInterval(timers.current);
      timers.current = setInterval(() => {
        void boss
          .send(ONBOARDING_FORMS_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
          .catch(() => undefined);
      }, deps.formPollMs);
      timers.current.unref();
    }
  }
  await boss.createQueue(ONBOARDING_FOLLOW_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(ONBOARDING_FOLLOW_QUEUE, async () => {
    const result = await runFollowSweep(deps.db, { now: deps.now() });
    if (result.reminded || result.errors) {
      console.info(
        `[worker] onboarding follow-up reminded=${result.reminded} errors=${result.errors}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    if (renderer)
      await boss.schedule(ONBOARDING_FORMS_QUEUE, deps.schedules.onboardingForms ?? '* * * * *');
    // Every hour: due dates are whole days, and a late run is harmless.
    await boss.schedule(ONBOARDING_FOLLOW_QUEUE, deps.schedules.onboardingFollow ?? '20 * * * *');
  }
}
