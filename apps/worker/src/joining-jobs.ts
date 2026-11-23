import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { runJoiningReminders, runLetterSweep, runUndertakingSweep } from '@solarhr/module-joining';

/** Makes the copies of undertakings people asked for and the probation letters HR decided on. */
export const JOINING_SWEEP_QUEUE = 'joining.sweep';
/** Reminds task owners, joiners (policies) and managers (probations). */
export const JOINING_REMINDERS_QUEUE = 'joining.reminders';

/**
 * Registers the joining queues and their schedules. Logs carry counts, never names. Every sweep is
 * idempotent and takes the time as an argument, so a re-run or a late run is harmless.
 */
export async function registerJoiningJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    /** Also poll for new copies and letters this often (ms); cron alone has a one-minute floor. */
    pollMs?: number | undefined;
    schedules: { joiningSweep?: string; joiningReminders?: string } | null;
  },
  timers: { current?: ReturnType<typeof setInterval> | undefined },
): Promise<void> {
  const renderer = deps.renderer;
  if (renderer) {
    await boss.createQueue(JOINING_SWEEP_QUEUE, { policy: 'stately', retryLimit: 1 });
    await boss.work(JOINING_SWEEP_QUEUE, async () => {
      const copies = await runUndertakingSweep(deps.db, { renderer, now: deps.now });
      const letters = await runLetterSweep(deps.db, { renderer, now: deps.now });
      if (copies.ready || copies.failed || letters.ready || letters.failed) {
        console.info(
          `[worker] joining copies ready=${copies.ready} failed=${copies.failed} letters ready=${letters.ready} waiting=${letters.waiting} failed=${letters.failed}`,
        );
      }
      return { copies, letters };
    });
    if (deps.pollMs) {
      if (timers.current) clearInterval(timers.current);
      timers.current = setInterval(() => {
        void boss
          .send(JOINING_SWEEP_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
          .catch(() => undefined);
      }, deps.pollMs);
      timers.current.unref();
    }
  }
  await boss.createQueue(JOINING_REMINDERS_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(JOINING_REMINDERS_QUEUE, async () => {
    const result = await runJoiningReminders(deps.db, { now: deps.now() });
    if (result.tasks || result.policies || result.probations || result.errors) {
      console.info(
        `[worker] joining reminders tasks=${result.tasks} policies=${result.policies} probations=${result.probations} errors=${result.errors}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    if (renderer)
      await boss.schedule(JOINING_SWEEP_QUEUE, deps.schedules.joiningSweep ?? '* * * * *');
    // Every hour: due dates are whole days, and a late run is harmless.
    await boss.schedule(JOINING_REMINDERS_QUEUE, deps.schedules.joiningReminders ?? '40 * * * *');
  }
}
