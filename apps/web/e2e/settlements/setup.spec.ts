import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import { APPROVER_STATE, CHETAN_STATE, IDS_FILE, LOGINS, MAKER_STATE, VERIFIER_STATE } from './env';
import {
  closeFnfDb,
  createFnfStory,
  pinServerClock,
  removeFnfData,
  restoreFnfSeed,
} from './support';

/**
 * Starts the settlement browser tests from nothing of this package's: removes what an earlier run made
 * (by its own entity, seats and names), signs in a payroll maker, a second payroll person, an HR
 * administrator who approves and the leaver Chetan as himself, makes the story through the services
 * (support.ts) and fixes the server's clock on Wednesday 28 October 2026.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(900_000);
  mkdirSync(dirname(MAKER_STATE), { recursive: true });
  pinServerClock(PAYROLL_CLOCK_FILE);
  restoreFnfSeed();
  await removeFnfData();
  const staff: Record<string, { id: string }> = {};
  for (const [state, name, role, key] of [
    [MAKER_STATE, LOGINS.maker, 'payroll', 'maker'],
    [VERIFIER_STATE, LOGINS.verifier, 'payroll', 'verifier'],
    [APPROVER_STATE, LOGINS.approver, 'hr_admin', 'approver'],
    [CHETAN_STATE, LOGINS.chetan, 'employee', 'chetan'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [role]);
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = await createFnfStory({
    preparer: staff.maker!.id,
    verifier: staff.verifier!.id,
    approver: staff.approver!.id,
    chetan: staff.chetan!.id,
  });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  await closeFnfDb();
  await closeOrgDb();
});
