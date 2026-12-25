import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { DESKTOP_STATE, PAYROLL_STATE, PEOPLE, PHONE_STATE } from './env';
import { closeTaxDb, createTaxStory, removeTaxData } from './support';

/**
 * Starts the tax browser tests from nothing of this package's: removes what an earlier run made,
 * signs in two employees, a payroll person and an HR administrator, makes a team with approved pay,
 * and sets this year's declaration dates through the services.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(DESKTOP_STATE), { recursive: true });
  await removeTaxData();
  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [DESKTOP_STATE, PEOPLE.desktop, ['employee'], 'desktop'],
    [PHONE_STATE, PEOPLE.phone, ['employee'], 'phone'],
    [PAYROLL_STATE, PEOPLE.payroll, ['payroll', 'employee'], 'payroll'],
    [null, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    if (state) await context.storageState({ path: state });
    await context.close();
  }
  await createTaxStory({
    desktop: staff['desktop']!.id,
    phone: staff['phone']!.id,
    payroll: staff['payroll']!.id,
    hr: staff['hr']!.id,
  });
  await closeTaxDb();
  await closeOrgDb();
});
