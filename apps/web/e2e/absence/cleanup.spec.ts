import { test as teardown } from '@playwright/test';
import { closeAbsenceDb, restoreAbsenceData } from './support';

teardown('remove what the absence test made', async () => {
  await restoreAbsenceData();
  await closeAbsenceDb();
});
