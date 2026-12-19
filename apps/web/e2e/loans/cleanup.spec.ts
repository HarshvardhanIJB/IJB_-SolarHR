import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeLoansDb, removeLoansData } from './support';

/**
 * Runs after every other loans project, whether or not they passed (it is the teardown of
 * `loan-setup`): removes this package's entity, seats, people, loans, approvals and logins, so no
 * loan of ours turns up in another package's lists.
 */
teardown('remove the team and the loans of the loans tests', async () => {
  await removeLoansData();
  await closeLoansDb();
  await closeOrgDb();
});
