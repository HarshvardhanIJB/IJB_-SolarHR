import { test as teardown } from '@playwright/test';
import { closeOffDb, restoreOffData, restorePayrollClock } from './support';

teardown('remove what the offboarding tests made', async () => {
  await restoreOffData();
  await closeOffDb();
  restorePayrollClock();
});
