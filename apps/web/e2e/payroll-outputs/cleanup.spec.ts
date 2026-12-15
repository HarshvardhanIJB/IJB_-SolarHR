import { test as teardown } from '@playwright/test';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import { closeOutputsDb, removeOutputsData, restoreServerClock } from './support';

/**
 * Runs after every other payroll outputs project, whether or not they passed (it is the teardown of
 * `payout-setup`): removes this package's entity, seats, people, runs, outputs, files and payments, so
 * nothing of ours can lock a day another package's tests use.
 */
teardown('remove the team, the runs and what they produced', async () => {
  // First, so it happens also when a project failed half-way.
  restoreServerClock(PAYROLL_CLOCK_FILE);
  await removeOutputsData();
  await closeOutputsDb();
});
