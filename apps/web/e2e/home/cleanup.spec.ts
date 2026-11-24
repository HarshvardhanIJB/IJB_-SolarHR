import { test as teardown } from '@playwright/test';
import { closeAllHomeDbs, removeHomeData, restoreClocks } from './support';

/** Removes the team and its work, and puts the attendance and leave clocks back as they were. */
teardown('remove the team and put the clocks back', async () => {
  teardown.setTimeout(120_000);
  await removeHomeData();
  restoreClocks();
  await closeAllHomeDbs();
});
