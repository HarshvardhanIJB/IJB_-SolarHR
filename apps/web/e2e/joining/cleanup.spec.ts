import { test as cleanup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeJoiningDb, restoreJoiningData } from './support';

/** Runs after every joining project, passed or not: this package's people, seats and joiners are removed again. */
cleanup('remove the joining data', async () => {
  cleanup.setTimeout(120_000);
  await restoreJoiningData();
  await closeJoiningDb();
  await closeOrgDb();
});
