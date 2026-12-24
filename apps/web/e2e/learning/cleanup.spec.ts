import { test as cleanup } from '@playwright/test';
import { closeLearningDb, removeLearningData } from './support';

cleanup('remove everything the learning tests made', async () => {
  cleanup.setTimeout(120_000);
  await removeLearningData();
  await closeLearningDb();
});
