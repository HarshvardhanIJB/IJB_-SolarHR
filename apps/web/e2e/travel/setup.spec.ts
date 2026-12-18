import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  ASHA_STATE,
  BALA_STATE,
  FINANCE_STATE,
  IDS_FILE,
  LEAD_STATE,
  NOW,
  PAYER_STATE,
  PEOPLE,
  VERIFIER_STATE,
} from './env';
import {
  closeTravelDb,
  createTravelScreens,
  createTravelStory,
  moveClock,
  removeTravelData,
  restoreSeeds,
} from './support';

/**
 * Starts the travel browser tests from nothing of this package's: removes what an earlier run made (by
 * its own entity, seats and names), signs in the people of the story (two employees, their manager, a
 * verifier, a finance approver and a person who pays), makes the team, and fixes the server's clocks on
 * Monday 28 September 2026, 10:00 in India.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the team and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(ASHA_STATE), { recursive: true });
  moveClock(NOW);
  await removeTravelData();
  restoreSeeds();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
    [BALA_STATE, PEOPLE.bala, ['employee'], 'bala'],
    [LEAD_STATE, PEOPLE.lead, ['hiring_manager', 'employee'], 'lead'],
    [VERIFIER_STATE, PEOPLE.verifier, ['hr_executive', 'employee'], 'verifier'],
    [FINANCE_STATE, PEOPLE.finance, ['payroll', 'employee'], 'finance'],
    [PAYER_STATE, PEOPLE.payer, ['payroll', 'employee'], 'payer'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = await createTravelStory({
    asha: staff.asha!.id,
    bala: staff.bala!.id,
    lead: staff.lead!.id,
    verifier: staff.verifier!.id,
    finance: staff.finance!.id,
    payer: staff.payer!.id,
  });
  const screens = await createTravelScreens(ids);
  writeFileSync(IDS_FILE, JSON.stringify({ ...ids, screens }));
  await closeTravelDb();
  await closeOrgDb();
});
