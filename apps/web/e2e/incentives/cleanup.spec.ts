import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeIncentivesDb, removeIncentivesData } from './support';

/**
 * Runs after every other incentives project, whether or not they passed (it is the teardown of
 * `inc-setup`): removes this package's entity, seats, people, scheme, inputs, cycles, approvals and
 * logins, so nothing of ours turns up in another package's lists.
 */
teardown('remove the team and the incentives of the incentives tests', async () => {
  await removeIncentivesData();
  await closeIncentivesDb();
  await closeOrgDb();
});
