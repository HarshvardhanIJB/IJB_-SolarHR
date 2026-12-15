import { test as teardown } from '@playwright/test';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import { closeFnfDb, removeFnfData, restoreServerClock } from './support';

/**
 * Runs after every other settlement project, whether or not they passed (the teardown of `fnf-setup`):
 * removes this package's entity, seats, people, runs, outputs, settlements, bonus runs, provisions and
 * statements, so nothing of ours is left for another package's tests.
 */
teardown('remove the team, the runs, the settlements and what they produced', async () => {
  // First, so it happens also when a project failed half-way.
  restoreServerClock(PAYROLL_CLOCK_FILE);
  await removeFnfData();
  await closeFnfDb();
});
