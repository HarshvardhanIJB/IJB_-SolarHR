import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  APPROVER_STATE,
  ASHA_STATE,
  ENTRY_STATE,
  IDS_FILE,
  MAKER_STATE,
  PEOPLE,
  VERIFIER_STATE,
} from './env';
import {
  closeIncentivesDb,
  createIncentivesStory,
  removeIncentivesData,
  restoreSeeds,
} from './support';

/**
 * Starts the incentives browser tests from nothing of this package's: removes what an earlier run made
 * (by its own entity, seats and names), signs in the people of the story (an employee, a person who
 * computes cycles, a verifier from payroll, a second HR administrator who approves, an executive who
 * enters inputs), makes the team, a slab scheme, inputs for August and September, and the August cycle
 * computed, verified, approved and paid. The September cycle is left as a draft for the flow.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(ASHA_STATE), { recursive: true });
  await removeIncentivesData();
  await restoreSeeds();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
    [MAKER_STATE, PEOPLE.maker, ['hr_admin', 'employee'], 'maker'],
    [VERIFIER_STATE, PEOPLE.verifier, ['payroll', 'employee'], 'verifier'],
    [APPROVER_STATE, PEOPLE.approver, ['hr_admin', 'employee'], 'approver'],
    [ENTRY_STATE, PEOPLE.entry, ['hr_executive', 'employee'], 'entry'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  const context = await browser.newContext(own(baseURL!));
  staff.bala = await signInAs(context, baseURL!, PEOPLE.bala, ['employee']);
  await context.close();

  const ids = await createIncentivesStory({
    asha: staff.asha!.id,
    bala: staff.bala!.id,
    maker: staff.maker!.id,
    verifier: staff.verifier!.id,
    approver: staff.approver!.id,
    entry: staff.entry!.id,
  });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  await closeIncentivesDb();
  await closeOrgDb();
});
