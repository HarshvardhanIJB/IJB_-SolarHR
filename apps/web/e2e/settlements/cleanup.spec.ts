import { test as teardown } from '@playwright/test';
import { closeFnfDb, removeFnfData, restoreServerClocks } from './support';

/**
 * Runs after every other settlement project, whether or not they passed (the teardown of `fnf-setup`):
 * removes this package's entity, seats, people, runs, outputs, settlements, bonus runs, provisions and
 * statements, so nothing of ours is left for another package's tests, and puts the server's clocks back.
 */
teardown('remove the team, the runs, the settlements and what they produced', async () => {
  await removeFnfData();
  await closeFnfDb();
  restoreServerClocks();
});
