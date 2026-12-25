import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import { runAccrualJob, runCompOffJob, runLeaveRulesJob } from '@solarhr/module-leave';
import { registerLeavePayroll } from '@solarhr/module-leave-pay';

// The pay line of an encashment, for the runs this worker computes and locks.
registerLeavePayroll();

/** Credits leave accrual for the periods that have started (LVE-03). */
export const LEAVE_ACCRUAL_QUEUE = 'leave.accrual';
/** Credits approved holiday work as compensatory days off, warns about expiring credits and expires unused ones (LVE-05). */
export const LEAVE_COMP_OFF_QUEUE = 'leave.comp-off';

/**
 * Registers the leave queues and their schedules. Logs carry counts, never names or dates of leave.
 * Both jobs are idempotent (a ledger key per period or claim) and take the time as an argument.
 */
export async function registerLeaveJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { leaveAccrual?: string; leaveCompOff?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(LEAVE_ACCRUAL_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(LEAVE_ACCRUAL_QUEUE, async () => {
    const result = await runAccrualJob(deps.db, { now: deps.now() });
    console.info(`[worker] leave accrual credited=${result.credited} errors=${result.errors}`);
    // The company's own rules run on the same nightly beat.
    const rules = await runLeaveRulesJob(deps.db, { now: deps.now() });
    console.info(
      `[worker] leave rules blocks=${rules.granted} absences=${rules.alerts} proposals=${rules.proposals} errors=${rules.errors}`,
    );
    for (const failure of rules.failed) {
      console.error(
        `[worker] leave rules failed part=${failure.part} org=${failure.orgId} error=${failure.error}`,
      );
    }
    return result;
  });
  await boss.createQueue(LEAVE_COMP_OFF_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(LEAVE_COMP_OFF_QUEUE, async () => {
    const result = await runCompOffJob(deps.db, { now: deps.now() });
    console.info(
      `[worker] leave comp-off credited=${result.credited} expired=${result.expired} notices=${result.noticesSent} errors=${result.errors}`,
    );
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(LEAVE_ACCRUAL_QUEUE, deps.schedules.leaveAccrual ?? '15 21 * * *');
    await boss.schedule(LEAVE_COMP_OFF_QUEUE, deps.schedules.leaveCompOff ?? '45 21 * * *');
  }
}
