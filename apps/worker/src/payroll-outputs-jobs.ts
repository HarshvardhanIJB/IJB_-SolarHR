import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { OUTPUTS_QUEUE, runOutputsSweep } from '@solarhr/module-payroll-outputs';

/** Makes the payslips, the register and the files of locked payroll runs (WP-34). The payload carries nothing: runs are read from the database. */
export const PAYROLL_OUTPUTS_QUEUE = OUTPUTS_QUEUE;

/**
 * Registers the outputs queue. A run is claimed by a conditional update, so a repeat or a second
 * worker is harmless. Logs carry counts only, never a name or an amount. Payslips and the register
 * PDF need the renderer; without one the data rows are still made and the PDFs wait.
 */
export async function registerPayrollOutputsJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    /** Also poll for queued runs this often (ms); cron alone has a one-minute floor. */
    pollMs?: number | undefined;
    schedules: { payrollOutputs?: string } | null;
  },
  timers: { current?: ReturnType<typeof setInterval> | undefined },
): Promise<void> {
  await boss.createQueue(PAYROLL_OUTPUTS_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(PAYROLL_OUTPUTS_QUEUE, async () => {
    const result = await runOutputsSweep(deps.db, {
      now: deps.now(),
      deps: deps.renderer ? { renderer: deps.renderer } : {},
    });
    if (result.generated || result.failed || result.rendered || result.slips) {
      console.info(
        `[worker] payroll outputs generated=${result.generated} slips=${result.slips} rendered=${result.rendered} failed=${result.failed}`,
      );
    }
    return result;
  });
  if (deps.pollMs) {
    if (timers.current) clearInterval(timers.current);
    timers.current = setInterval(() => {
      void boss
        .send(PAYROLL_OUTPUTS_QUEUE, {}, { singletonKey: 'poll', singletonSeconds: 1 })
        .catch(() => undefined);
    }, deps.pollMs);
    timers.current.unref();
  }
  if (deps.schedules) {
    await boss.schedule(PAYROLL_OUTPUTS_QUEUE, deps.schedules.payrollOutputs ?? '* * * * *');
  }
}
