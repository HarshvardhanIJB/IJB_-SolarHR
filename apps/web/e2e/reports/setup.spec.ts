import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { HR_STATE, LEAD_STATE, LOGINS } from './env';
import { closeReportsDb, makeTeam, removeReportData, restoreSeeds } from './support';

/** Starts the report browser tests from nothing of this group's: its own team, a lead and an HR administrator. */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('make the team and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(LEAD_STATE), { recursive: true });
  await removeReportData();
  restoreSeeds();
  for (const [state, name, roles] of [
    [LEAD_STATE, LOGINS.lead, ['hiring_manager', 'employee']],
    [HR_STATE, LOGINS.hr, ['hr_admin', 'employee']],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    const staff = await signInAs(context, baseURL!, name, [...roles]);
    if (state === LEAD_STATE) await makeTeam(staff.id);
    await context.storageState({ path: state });
    await context.close();
  }
  await closeReportsDb();
  await closeOrgDb();
});
