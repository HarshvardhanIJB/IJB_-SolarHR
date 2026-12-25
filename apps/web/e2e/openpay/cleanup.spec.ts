import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeOpeningDb, removeOpeningData } from './support';

/** Runs after every other openpay project, whether or not they passed. */
teardown('remove the team and the figures of the opening pay tests', async () => {
  await removeOpeningData();
  await closeOpeningDb();
  await closeOrgDb();
});
