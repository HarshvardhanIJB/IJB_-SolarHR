import { test as cleanup } from '@playwright/test';
import { closeAstDb, restoreAstData } from './support';

cleanup('remove what the asset and movement tests made', async () => {
  await restoreAstData();
  await closeAstDb();
});
