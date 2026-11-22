import { test as teardown } from '@playwright/test';
import { closeCloseDb, removeCloseData, restoreClocks } from './support';

/**
 * Runs after every other period-close project, whether or not they passed (it is the teardown of
 * `close-setup`): puts the attendance and leave clocks back and removes this package's entity, seats,
 * people, periods, sign-offs and snapshots, so no closed period of ours can ever lock a day another
 * package's tests use and the other packages' set-up never meets our rows.
 */
teardown('put the clocks back and remove the team of the period-close tests', async () => {
  restoreClocks();
  await removeCloseData();
  await closeCloseDb();
});
