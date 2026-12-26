import type { PgBoss } from 'pg-boss';
import type { Database } from '@solarhr/db';
import {
  runAutoCheckoutSweep,
  runLateSettleSweep,
  runLocationRetentionSweep,
  runNightlyRecompute,
} from '@solarhr/module-attendance';

/** Adds the check-out for days left open once the policy's automatic check-out time has passed (ATT-01). */
export const ATTENDANCE_AUTO_CHECKOUT_QUEUE = 'attendance.auto-checkout';
/** Brings recent attendance days up to date for everyone: finishes yesterday, picks up rule and roster changes (ATT-04). */
export const ATTENDANCE_NIGHTLY_QUEUE = 'attendance.nightly-recompute';
/** Deletes punch and check-in positions (and check-in photos) past the company's retention period. */
export const ATTENDANCE_LOCATION_RETENTION_QUEUE = 'attendance.location-retention';
/** Records the loss of pay of late deductions once their leave part is approved. */
export const ATTENDANCE_LATE_SETTLE_QUEUE = 'attendance.late-settle';

/**
 * Registers the attendance queues and their schedules. Logs carry counts, never names, times or
 * locations. Both sweeps are idempotent and take the time as an argument.
 */
export async function registerAttendanceJobs(
  boss: PgBoss,
  deps: {
    db: Database;
    now: () => Date;
    schedules: { attendanceAutoCheckout?: string; attendanceNightly?: string } | null;
  },
): Promise<void> {
  await boss.createQueue(ATTENDANCE_AUTO_CHECKOUT_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(ATTENDANCE_AUTO_CHECKOUT_QUEUE, async () => {
    const result = await runAutoCheckoutSweep(deps.db, { now: deps.now() });
    if (result.closed || result.errors) {
      console.info(
        `[worker] attendance auto-checkout closed=${result.closed} errors=${result.errors}`,
      );
    }
    return result;
  });
  await boss.createQueue(ATTENDANCE_NIGHTLY_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(ATTENDANCE_NIGHTLY_QUEUE, async () => {
    const result = await runNightlyRecompute(deps.db, { now: deps.now() });
    console.info(
      `[worker] attendance nightly people=${result.people} written=${result.written} errors=${result.errors}`,
    );
    return result;
  });
  await boss.createQueue(ATTENDANCE_LATE_SETTLE_QUEUE, { policy: 'stately', retryLimit: 1 });
  await boss.work(ATTENDANCE_LATE_SETTLE_QUEUE, async () => {
    const result = await runLateSettleSweep(deps.db);
    if (result.recorded || result.errors) {
      console.info(
        `[worker] attendance late-settle recorded=${result.recorded} errors=${result.errors}`,
      );
    }
    return result;
  });
  await boss.createQueue(ATTENDANCE_LOCATION_RETENTION_QUEUE, {
    policy: 'stately',
    retryLimit: 1,
  });
  await boss.work(ATTENDANCE_LOCATION_RETENTION_QUEUE, async () => {
    const result = await runLocationRetentionSweep(deps.db, { now: deps.now() });
    if (result.positions || result.photos || result.errors) {
      console.info(
        `[worker] attendance location-retention positions=${result.positions} photos=${result.photos} errors=${result.errors}`,
      );
    }
    return result;
  });
  if (deps.schedules) {
    await boss.schedule(ATTENDANCE_LOCATION_RETENTION_QUEUE, '15 21 * * *');
    await boss.schedule(ATTENDANCE_LATE_SETTLE_QUEUE, '*/10 * * * *');
    await boss.schedule(
      ATTENDANCE_AUTO_CHECKOUT_QUEUE,
      deps.schedules.attendanceAutoCheckout ?? '*/10 * * * *',
    );
    await boss.schedule(
      ATTENDANCE_NIGHTLY_QUEUE,
      deps.schedules.attendanceNightly ?? '30 20 * * *',
    );
  }
}
