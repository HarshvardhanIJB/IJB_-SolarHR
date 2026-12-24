import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { ACCOUNTS_STATE, CUSTODIAN_STATE, DIRECTOR_STATE, PEOPLE } from './env';
import {
  addPerson,
  closePettyDb,
  fillFloat,
  openFloat,
  removePettyData,
  writeIds,
} from './support';

/**
 * Removes what an earlier run made, signs in a custodian, an accounts person and a director, and
 * opens the float the screens read, with its opening cash and one voucher.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('sign in the petty cash people and open a float', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(CUSTODIAN_STATE), { recursive: true });
  await removePettyData();

  const users: Record<string, string> = {};
  for (const [state, name, roles, key] of [
    [CUSTODIAN_STATE, PEOPLE.custodian, ['employee'], 'custodian'],
    [ACCOUNTS_STATE, PEOPLE.accounts, ['payroll', 'employee'], 'accounts'],
    [DIRECTOR_STATE, PEOPLE.director, ['director', 'employee'], 'director'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    users[key] = (await signInAs(context, baseURL!, name, [...roles])).id;
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = {
    custodianUser: users.custodian!,
    custodianPerson: await addPerson(users.custodian!, PEOPLE.custodian),
    accountsUser: users.accounts!,
    directorUser: users.director!,
  };
  const made = await openFloat(ids, 'EPS1');
  await fillFloat(ids, made);
  writeIds({ ...ids, screensFloat: made.floatId });
  await closePettyDb();
  await closeOrgDb();
});
