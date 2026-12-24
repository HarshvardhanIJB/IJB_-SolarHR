import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeGoLiveDb, removeGoLiveData } from './support';

/** Runs after every other migration project (the teardown of `mig-setup`): removes the rows and logins this group made. */
teardown('remove the backup rows and logins of the migration tests', async () => {
  await removeGoLiveData();
  await closeGoLiveDb();
  await closeOrgDb();
});
