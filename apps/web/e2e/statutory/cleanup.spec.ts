import { test as teardown } from '@playwright/test';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import { closeStatDb, removeStatData, restoreServerClock } from './support';

/**
 * Runs after every other statutory project, whether or not they passed (it is the teardown of
 * `stat-setup`): removes this package's entity, seats, people, runs, outputs, filings, files and
 * records, so nothing of ours can lock a day another package's tests use.
 */
teardown('remove the team, the runs, the filings and what they produced', async () => {
  // First, so it happens also when a project failed half-way.
  restoreServerClock(PAYROLL_CLOCK_FILE);
  await removeStatData();
  await closeStatDb();
});
