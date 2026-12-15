import { test as teardown } from '@playwright/test';
import { closePayrollDb, removePayrollData, restoreServerClock } from './support';

/**
 * Runs after every other payroll project, whether or not they passed (it is the teardown of
 * `payroll-setup`): removes this package's entity, seats, people, periods, snapshots, runs, adjustments,
 * holds and pay settings, so no closed period of ours can ever lock a day another package's tests use
 * and the other packages' set-up never meets our rows. Puts the payroll clock file back first, so it
 * happens also when a project failed half-way.
 */
teardown('remove the team and the runs of the payroll tests', async () => {
  restoreServerClock();
  await removePayrollData();
  await closePayrollDb();
});
