import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  APPROVER_STATE,
  ASHA_STATE,
  BALA_STATE,
  CHETAN_STATE,
  HR_STATE,
  IDS_FILE,
  PEOPLE,
} from './env';
import { closeBenefitsDb, createBenefitsStory, removeBenefitsData, restoreSeeds } from './support';

/**
 * Starts the benefits browser tests from nothing of this package's: removes what an earlier run made,
 * signs in the three employees, an HR administrator and a second one who approves, then makes the team,
 * the policy and Chetan's enrolment.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(ASHA_STATE), { recursive: true });
  await removeBenefitsData();
  restoreSeeds();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
    [BALA_STATE, PEOPLE.bala, ['employee'], 'bala'],
    [CHETAN_STATE, PEOPLE.chetan, ['employee'], 'chetan'],
    [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
    [APPROVER_STATE, PEOPLE.approver, ['hr_admin', 'employee'], 'approver'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = await createBenefitsStory({
    asha: staff.asha!.id,
    bala: staff.bala!.id,
    chetan: staff.chetan!.id,
    hr: staff.hr!.id,
    approver: staff.approver!.id,
  });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  await closeBenefitsDb();
  await closeOrgDb();
});
