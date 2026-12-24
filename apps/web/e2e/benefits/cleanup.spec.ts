import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closeBenefitsDb, removeBenefitsData } from './support';

/** The teardown of `benefits-setup`: removes this package's entity, people, policy and logins. */
teardown('remove the team and the policy of the benefits tests', async () => {
  await removeBenefitsData();
  await closeBenefitsDb();
  await closeOrgDb();
});
