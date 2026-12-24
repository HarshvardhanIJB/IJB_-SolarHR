import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { ASHA_STATE, BALA_STATE, LEAD_STATE } from './env';
import { closeSheetDb, createSheetTeam, removeSheetData } from './support';

/** Removes what an earlier run made, signs in two technicians and their lead, and makes the team. */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('make the team and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(ASHA_STATE), { recursive: true });
  await removeSheetData();
  const users: Record<string, string> = {};
  for (const [state, name, roles, key] of [
    [LEAD_STATE, 'Lata Shah Demo-Close', ['hiring_manager', 'employee'], 'lead'],
    [ASHA_STATE, 'Asha Pillai Demo-Close', ['employee'], 'asha'],
    [BALA_STATE, 'Bala Menon Demo-Close', ['employee'], 'bala'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    users[key] = (await signInAs(context, baseURL!, name, [...roles])).id;
    await context.storageState({ path: state });
    await context.close();
  }
  await createSheetTeam({ lead: users.lead!, asha: users.asha!, bala: users.bala! });
  await closeSheetDb();
  await closeOrgDb();
});
