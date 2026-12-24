import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeEngagementDb, removeEngagementData } from './support';

/** Teardown of `engage-setup`, run whether or not the tests passed. */
teardown('remove the departments, surveys and announcements of these tests', async () => {
  await removeEngagementData();
  await closeEngagementDb();
  await closeOrgDb();
});
