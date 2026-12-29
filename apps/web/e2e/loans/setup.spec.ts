import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { APPROVER_STATE, ASHA_STATE, HR_STATE, IDS_FILE, PAYER_STATE, PEOPLE } from './env';
import { closeLoansDb, createLoansStory, removeLoansData, restoreSeeds } from './support';

/**
 * Starts the loans browser tests from nothing of this package's: removes what an earlier run made (by its
 * own entity, seats and names), signs in the people of the story (an employee, an HR administrator who
 * raises loans, a second HR administrator who approves, a payroll person who pays out), makes the team and
 * two loans: one waiting for approval and one approved and paid out. Nothing here pins a clock: loans work
 * on the day the tests run, so no date is asserted.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(ASHA_STATE), { recursive: true });
  await removeLoansData();
  restoreSeeds();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
    [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
    [APPROVER_STATE, PEOPLE.approver, ['hr_admin', 'employee'], 'approver'],
    [PAYER_STATE, PEOPLE.payer, ['payroll', 'employee'], 'payer'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  // A login used only through the services (never in a browser).
  const context = await browser.newContext(own(baseURL!));
  staff.bala = await signInAs(context, baseURL!, PEOPLE.bala, ['employee']);
  await context.close();

  const ids = await createLoansStory({
    asha: staff.asha!.id,
    bala: staff.bala!.id,
    hr: staff.hr!.id,
    approver: staff.approver!.id,
    payer: staff.payer!.id,
  });
  writeFileSync(IDS_FILE, JSON.stringify(ids));

  // The first visit compiles each route on a cold development server: paid here, not by the first
  // screen test.
  const warm = await browser.newContext({ ...own(baseURL!), storageState: HR_STATE });
  const page = await warm.newPage();
  for (const path of ['/staff/loans', `/staff/loans/${ids.loans.running}`]) {
    await page.goto(path, { timeout: 120_000 });
    await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 90_000 });
  }
  await warm.close();
  await closeLoansDb();
  await closeOrgDb();
});
