import { test as teardown } from '@playwright/test';
import { closeFnfDb, removeFnfData, restoreServerClocks } from './support';

/**
 * Runs after every other settlement project, whether or not they passed (the teardown of `fnf-setup`):
 * puts the server's clocks back, then removes this package's entity, seats, people, runs, outputs,
 * settlements, bonus runs, provisions and statements (with the after-exit story's calendar-year
 * policy and ledger mappings), so nothing of ours is left for another package's tests.
 */
teardown('remove the team, the runs, the settlements and what they produced', async () => {
  // First, so it happens also when a project failed half-way.
  restoreServerClocks();
  await removeFnfData();
  await closeFnfDb();
});
