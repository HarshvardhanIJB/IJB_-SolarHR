import { test as teardown } from '@playwright/test';
import { closeAnalyticsDb, removeAnalyticsData } from './support';

/** Removes this package's requisitions and applicants, whether or not the checks passed. */
teardown('remove the data of the analytics checks', async () => {
  await removeAnalyticsData();
  await closeAnalyticsDb();
});
