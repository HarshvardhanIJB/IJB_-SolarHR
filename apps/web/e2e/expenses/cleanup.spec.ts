import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeExpensesDb, removeExpensesData, restoreServerClocks } from './support';

/**
 * Runs after every other expenses project, whether or not they passed (it is the teardown of
 * `exp-setup`): removes this package's entity, seats, people, claims, approvals and payroll runs, and
 * puts the payroll clock file back, so no closed period of ours can lock a day another package's tests
 * use and no claim of ours turns up in another package's lists.
 */
teardown('remove the team and the claims of the expenses tests', async () => {
  await removeExpensesData();
  restoreServerClocks();
  await closeExpensesDb();
  await closeOrgDb();
});
