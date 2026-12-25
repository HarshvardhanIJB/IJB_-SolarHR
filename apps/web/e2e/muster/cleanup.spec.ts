import { test as teardown } from '@playwright/test';
import { cleanUp, closeMusterDb } from './db';

teardown('remove the codes, layouts, decisions and late days this group made', async () => {
  await cleanUp();
  await closeMusterDb();
});
