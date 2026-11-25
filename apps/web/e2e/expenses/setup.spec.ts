import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  ASHA_STATE,
  FINANCE_STATE,
  HR_STATE,
  IDS_FILE,
  LEAD_STATE,
  PAYER_STATE,
  PEOPLE,
  VERIFIER_STATE,
} from './env';
import {
  closeExpensesDb,
  createExpensesStory,
  pinServerClocks,
  removeExpensesData,
  restoreSeeds,
} from './support';

/**
 * Starts the expenses browser tests from nothing of this package's: removes what an earlier run made
 * (by its own entity, seats and names), signs in the people of the story (an employee, her manager, a
 * verifier, a finance approver, a person who pays, HR), makes the team and the claims at every stage,
 * and fixes the server's clocks on Monday 28 September 2026, 10:00 in India.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(ASHA_STATE), { recursive: true });
  pinServerClocks();
  await removeExpensesData();
  restoreSeeds();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
    [LEAD_STATE, PEOPLE.lead, ['hiring_manager', 'employee'], 'lead'],
    [VERIFIER_STATE, PEOPLE.verifier, ['hr_executive', 'employee'], 'verifier'],
    [FINANCE_STATE, PEOPLE.finance, ['payroll', 'employee'], 'finance'],
    [PAYER_STATE, PEOPLE.payer, ['payroll', 'employee'], 'payer'],
    [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  // Logins used only through the services (never in a browser).
  for (const [name, roles, key] of [
    [PEOPLE.bala, ['employee'], 'bala'],
    [PEOPLE.chetan, ['employee'], 'chetan'],
    [PEOPLE.preparer, ['payroll'], 'preparer'],
    [PEOPLE.runVerifier, ['payroll'], 'runVerifier'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.close();
  }
  const ids = await createExpensesStory({
    asha: staff.asha!.id,
    bala: staff.bala!.id,
    chetan: staff.chetan!.id,
    lead: staff.lead!.id,
    verifier: staff.verifier!.id,
    finance: staff.finance!.id,
    payer: staff.payer!.id,
    hr: staff.hr!.id,
    preparer: staff.preparer!.id,
    runVerifier: staff.runVerifier!.id,
  });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  await closeExpensesDb();
  await closeOrgDb();
});
