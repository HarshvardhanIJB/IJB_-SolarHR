import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closePettyDb, removePettyData } from './support';

/** The teardown of `petty-setup`: removes the floats, their books and the logins this package made. */
teardown('remove what the petty cash tests made', async () => {
  await removePettyData();
  await closePettyDb();
  await closeOrgDb();
});
