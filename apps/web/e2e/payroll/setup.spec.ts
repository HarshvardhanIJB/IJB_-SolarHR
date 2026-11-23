import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  APPROVER_STATE,
  IDS_FILE,
  PAYER_STATE,
  PEOPLE,
  PREPARER_STATE,
  READER_STATE,
  VERIFIER_STATE,
} from './env';
import {
  closePayrollDb,
  createPayrollStory,
  pinServerClock,
  removePayrollData,
  restorePayrollSeed,
} from './support';

/**
 * Starts the payroll browser tests from nothing of this package's: removes what an earlier run made
 * (by its own entity, seats and names), signs in four payroll people (a preparer, a verifier, an
 * approver, a person who records payments) and a reader who may see runs but no figures, makes the
 * story (a team of invented people, August and September 2026 paid, October's attendance closed, a
 * supplementary run in draft) and fixes the server's clock on Wednesday 28 October 2026.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(PREPARER_STATE), { recursive: true });
  pinServerClock();
  await removePayrollData();
  restorePayrollSeed();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, role, key] of [
    [PREPARER_STATE, PEOPLE.preparer, 'payroll', 'preparer'],
    [VERIFIER_STATE, PEOPLE.verifier, 'payroll', 'verifier'],
    [APPROVER_STATE, PEOPLE.approver, 'hr_admin', 'approver'],
    [PAYER_STATE, PEOPLE.payer, 'payroll', 'payer'],
    [READER_STATE, PEOPLE.reader, 'hr_executive', 'reader'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [role]);
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = await createPayrollStory({
    preparer: staff.preparer!.id,
    verifier: staff.verifier!.id,
    approver: staff.approver!.id,
    payer: staff.payer!.id,
  });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  await closePayrollDb();
  await closeOrgDb();
});
