import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import type { PdfRenderer } from '@solarhr/core/templates';
import { QUEUES, runExportSweep, runScheduleSweep } from '@solarhr/module-reports';
import './report-catalogue';

/** Makes the large Excel and the PDF report files that were asked for, and removes expired ones (WP-60). */
export const REPORT_EXPORTS_QUEUE = QUEUES.exports;
/** Delivers scheduled reports that are due, each as its owner (WP-61a). */
export const REPORT_SCHEDULES_QUEUE = QUEUES.schedules;

/**
 * Registers the queue. A request is claimed by a conditional update, so a repeat or a second worker
 * is harmless; the payload carries nothing and logs carry counts only. Without a renderer the Excel
 * files are still made and PDF requests wait.
 */
export async function registerReportsJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    renderer?: PdfRenderer | undefined;
    schedules: { reportExports?: string; reportSchedules?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(REPORT_EXPORTS_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(REPORT_EXPORTS_QUEUE, async () => {
    const result = await runExportSweep(deps.db, {
      now: deps.now(),
      deps: deps.renderer ? { renderer: deps.renderer } : {},
    });
    if (result.made || result.failed || result.expired) {
      console.info(
        `[worker] report files made=${result.made} failed=${result.failed} expired=${result.expired}`,
      );
    }
    return result;
  });
  // A schedule is claimed by a conditional update too, so the same holds.
  await boss.createQueue(REPORT_SCHEDULES_QUEUE, { policy: 'stately', retryLimit: 0 });
  await boss.work(REPORT_SCHEDULES_QUEUE, async () => {
    try {
      const result = await runScheduleSweep(deps.db, { now: deps.now() });
      if (result.delivered || result.failed || result.expired || result.removalFailed) {
        console.info(
          `[worker] scheduled reports delivered=${result.delivered} failed=${result.failed} expired=${result.expired} removalFailed=${result.removalFailed}`,
        );
      }
      return result;
    } catch (error) {
      // The pass itself failed (no database, say). The name only: a message can carry values.
      console.error(`[worker] scheduled reports pass failed: ${(error as Error).name}`);
      throw error;
    }
  });
  if (deps.schedules) {
    await boss.schedule(REPORT_EXPORTS_QUEUE, deps.schedules.reportExports ?? '* * * * *');
    await boss.schedule(REPORT_SCHEDULES_QUEUE, deps.schedules.reportSchedules ?? '* * * * *');
  }
}
