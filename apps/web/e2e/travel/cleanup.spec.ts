import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeTravelDb, removeTravelData, restoreServerClocks } from './support';

/**
 * Runs after every other travel project, whether or not they passed (it is the teardown of
 * `trv-setup`): removes this package's entity, seats, people, trips, claims and approvals, and puts the
 * clock files back, so no trip of ours turns up in another package's lists.
 */
teardown('remove the team and the trips of the travel tests', async () => {
  await removeTravelData();
  restoreServerClocks();
  await closeTravelDb();
  await closeOrgDb();
});
