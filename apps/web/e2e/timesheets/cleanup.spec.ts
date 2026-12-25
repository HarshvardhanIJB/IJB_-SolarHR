import { test as teardown } from '@playwright/test';
import { closeSheetDb, removeSheetData } from './support';

/** The teardown of `sheets-setup`: removes this package's team, weeks and approvals. */
teardown('remove the team and its weeks', async () => {
  await removeSheetData();
  await closeSheetDb();
});
