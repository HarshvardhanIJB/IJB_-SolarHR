import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeTaxDb, removeTaxData } from './support';

/**
 * Runs after every other tax project, whether or not they passed (the teardown of `tax-setup`):
 * removes this package's dates, declarations, proofs, team and logins, and the pinned clock.
 */
teardown('remove the team, the dates and the declarations of the tax tests', async () => {
  await removeTaxData();
  await closeTaxDb();
  await closeOrgDb();
});
