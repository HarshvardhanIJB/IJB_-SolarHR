import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import {
  CONFIRMER_STATE,
  DIRECTOR_STATE,
  IDS_FILE,
  LOGINS,
  MAKER_STATE,
  VERIFIER_STATE,
} from './env';
import { closeStatDb, createStatStory, pinServerClock, removeStatData } from './support';

/**
 * Starts the statutory browser tests from nothing of this package's: removes what an earlier run made
 * (by its own entity, seats and names), signs in a payroll maker, a second payroll person, an HR
 * administrator who confirms records and a director who only reads the calendar, makes the story through
 * the services (a locked August, a person with no UAN, a person covered by ESI, an ESI return prepared with
 * its file; the worker makes the outputs) and fixes the server's clock on Wednesday 28 October 2026.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(900_000);
  mkdirSync(dirname(MAKER_STATE), { recursive: true });
  pinServerClock(PAYROLL_CLOCK_FILE);
  await removeStatData();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, role, key] of [
    [MAKER_STATE, LOGINS.maker, 'payroll', 'maker'],
    [VERIFIER_STATE, LOGINS.verifier, 'payroll', 'verifier'],
    [CONFIRMER_STATE, LOGINS.confirmer, 'hr_admin', 'confirmer'],
    [DIRECTOR_STATE, LOGINS.director, 'director', 'director'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [role]);
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = await createStatStory({ preparer: staff.maker!.id, verifier: staff.verifier!.id });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  await closeStatDb();
  await closeOrgDb();
});
