import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { PAYROLL_CLOCK_FILE } from '../payroll/env';
import {
  ASHA_STATE,
  BALA_STATE,
  CHETAN_STATE,
  IDS_FILE,
  LOGINS,
  MAKER_STATE,
  PEOPLE,
  RELEASER_STATE,
  VERIFIER_STATE,
  VIEWER_STATE,
} from './env';
import { closeOutputsDb, createOutputsStory, pinServerClock, removeOutputsData } from './support';

/**
 * Starts the payroll outputs browser tests from nothing of this package's: removes what an earlier run
 * made (by its own entity, seats and names), signs in four payroll people (a maker, a verifier, a second
 * person who releases bank files and a viewer who may read registers and costs) and three employees as
 * themselves, makes the story through the services (August with a held person and an award, September
 * with late loss of pay, a supplementary run that releases the held pay; the worker makes their
 * outputs) and fixes the server's clock on Wednesday 28 October 2026.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(900_000);
  mkdirSync(dirname(MAKER_STATE), { recursive: true });
  pinServerClock(PAYROLL_CLOCK_FILE);
  await removeOutputsData();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, role, key] of [
    [MAKER_STATE, LOGINS.maker, 'payroll', 'maker'],
    [VERIFIER_STATE, LOGINS.verifier, 'payroll', 'verifier'],
    [RELEASER_STATE, LOGINS.releaser, 'payroll', 'releaser'],
    [VIEWER_STATE, LOGINS.viewer, 'hr_admin', 'viewer'],
    [ASHA_STATE, PEOPLE.asha, 'employee', 'asha'],
    [BALA_STATE, PEOPLE.bala, 'employee', 'bala'],
    [CHETAN_STATE, PEOPLE.chetan, 'employee', 'chetan'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [role]);
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = await createOutputsStory({
    preparer: staff.maker!.id,
    verifier: staff.verifier!.id,
    releaser: staff.releaser!.id,
    employees: { asha: staff.asha!.id, bala: staff.bala!.id, chetan: staff.chetan!.id },
  });
  const logins = { maker: staff.maker!.id, viewer: staff.viewer!.id };
  writeFileSync(IDS_FILE, JSON.stringify({ ...ids, logins }));
  await closeOutputsDb();
  await closeOrgDb();
});
