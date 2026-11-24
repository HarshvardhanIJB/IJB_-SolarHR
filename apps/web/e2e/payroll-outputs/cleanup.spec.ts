import { test as teardown } from '@playwright/test';
import { closeOutputsDb, removeOutputsData } from './support';

/**
 * Runs after every other payroll outputs project, whether or not they passed (it is the teardown of
 * `payout-setup`): removes this package's entity, seats, people, runs, outputs, files and payments, so
 * nothing of ours can lock a day another package's tests use.
 */
teardown('remove the team, the runs and what they produced', async () => {
  await removeOutputsData();
  await closeOutputsDb();
});
