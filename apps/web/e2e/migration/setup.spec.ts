import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { ADMIN_STATE, HR_STATE, PEOPLE } from './env';
import {
  closeMigrationDb,
  insertBackupHistory,
  removeMigrationData,
  restoreSeeds,
} from './support';

/**
 * Starts the migration browser tests from nothing of this group's: removes what an earlier run made,
 * signs in an administrator (the backup screen) and an HR administrator (the go-live checklist), and
 * records a good backup with a passed restore test for the backup screen to show.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, record a backup and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(ADMIN_STATE), { recursive: true });
  await removeMigrationData();
  restoreSeeds();
  for (const [state, name, roles] of [
    [ADMIN_STATE, PEOPLE.admin, ['admin', 'employee']],
    [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee']],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  await insertBackupHistory();
  await closeMigrationDb();
  await closeOrgDb();
});
