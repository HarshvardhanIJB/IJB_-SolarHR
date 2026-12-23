import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeHelpDb, removeHelpData } from './support';

/**
 * Runs after every other help desk project, whether or not they passed (it is the teardown of
 * `help-setup`): removes the cases, matters, committee seats, FAQ articles and logins this package made,
 * so nothing of ours turns up in another package's lists.
 */
teardown('remove what the help desk tests made', async () => {
  await removeHelpData();
  await closeHelpDb();
  await closeOrgDb();
});
