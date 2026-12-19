import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeCompDb, resetCompensationData } from './db';

/**
 * Runs after every other revisions project, whether or not they passed (the teardown of
 * `rev-setup`): puts the compensation demo data back (which also removes the revisions, cycles and
 * proposals of these tests), so no pay of ours shows in another package's lists.
 */
teardown('put the compensation demo data back', async () => {
  teardown.setTimeout(300_000);
  await resetCompensationData();
  await closeCompDb();
  await closeOrgDb();
});
