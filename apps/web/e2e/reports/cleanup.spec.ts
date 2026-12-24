import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeReportsDb, removeReportData } from './support';

/** Runs after every other report project (the teardown of `reports-setup`). */
teardown('remove the team, logins and export requests of the report tests', async () => {
  await removeReportData();
  await closeReportsDb();
  await closeOrgDb();
});
