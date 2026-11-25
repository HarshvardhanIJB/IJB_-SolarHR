import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { QUEUES, runRegisterSweep, runReminderSweep } from '@solarhr/module-statutory';

/** Reminders of due statutory filings and the drawing of queued register PDFs (WP-36). Payloads carry nothing: work is read from the database. */
export const STATUTORY_REMINDER_QUEUE = QUEUES.reminders;
export const STATUTORY_REGISTER_QUEUE = QUEUES.registers;

/**
 * Registers both queues. The reminder pass is safe to repeat and to run from two workers: every lead
 * day, tier and person is decided once in a table with a unique key, and after the worker was asleep
 * the next pass sends the closest lead day and records the missed ones as skipped. Logs carry counts
 * only, never a name, a number or an amount.
 */
export async function registerStatutoryJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    schedules: { statutoryReminders?: string; statutoryRegisters?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(STATUTORY_REMINDER_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(STATUTORY_REMINDER_QUEUE, async () => {
    const result = await runReminderSweep(deps.db, { now: deps.now() });
    if (result.sent || result.skipped) {
      console.info(
        `[worker] statutory reminders sent=${result.sent} skipped=${result.skipped} obligations=${result.obligations}`,
      );
    }
    return result;
  });
  await boss.createQueue(STATUTORY_REGISTER_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(STATUTORY_REGISTER_QUEUE, async () => {
    const result = await runRegisterSweep(deps.db, {
      deps: deps.renderer ? { renderer: deps.renderer } : {},
    });
    if (result.rendered || result.failed)
      console.info(
        `[worker] statutory registers rendered=${result.rendered} failed=${result.failed}`,
      );
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(
      STATUTORY_REMINDER_QUEUE,
      deps.schedules.statutoryReminders ?? '*/30 * * * *',
    );
    if (deps.renderer)
      await boss.schedule(
        STATUTORY_REGISTER_QUEUE,
        deps.schedules.statutoryRegisters ?? '* * * * *',
      );
  }
}
