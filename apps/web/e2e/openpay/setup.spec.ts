import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { HR_STATE, PEOPLE, PREPARER_STATE, VERIFIER_STATE } from './env';
import { closeOpeningDb, createOpeningStory, removeOpeningData } from './support';

/** Starts from nothing of this package's: two payroll people, an HR administrator and a team. */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(PREPARER_STATE), { recursive: true });
  await removeOpeningData();
  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [PREPARER_STATE, PEOPLE.preparer, ['payroll', 'employee'], 'preparer'],
    [VERIFIER_STATE, PEOPLE.verifier, ['payroll', 'employee'], 'verifier'],
    [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  await createOpeningStory({ preparer: staff['preparer']!.id });
  await closeOpeningDb();
  await closeOrgDb();
});
