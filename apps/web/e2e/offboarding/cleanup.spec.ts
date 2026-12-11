import { test as teardown } from '@playwright/test';
import { closeOffDb, restoreOffData } from './support';

teardown('remove what the offboarding tests made', async () => {
  await restoreOffData();
  await closeOffDb();
});
