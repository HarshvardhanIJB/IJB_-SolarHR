import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  ENGAGE_HR_STATE,
  ENGAGE_IDS_FILE,
  LANES,
  SUFFIX,
  askerState,
  personName,
  type Ids,
} from './env';
import { closeEngagementDb, createLane, giveLogin, removeEngagementData } from './support';

const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make two departments and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(ENGAGE_HR_STATE), { recursive: true });
  await removeEngagementData();
  // Another package's tests may have reset roles: the module's grants and values, idempotent.
  execFileSync('pnpm', ['--filter', '@solarhr/module-engagement', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
  });

  const signIn = async (state: string, name: string, roles: string[]) => {
    const context = await browser.newContext(own(baseURL!));
    const staff = await signInAs(context, baseURL!, name, roles);
    await context.storageState({ path: state });
    await context.close();
    return staff;
  };
  const hr = await signIn(ENGAGE_HR_STATE, `Hema ${SUFFIX}`, ['hr_admin', 'employee']);
  const ids = {} as Ids;
  for (const lane of LANES) {
    ids[lane] = await createLane(lane, hr.id);
    const asker = await signIn(askerState(lane), `${personName(lane, 1)} ${SUFFIX}`, ['employee']);
    await giveLogin(personName(lane, 1), asker.id);
  }
  writeFileSync(ENGAGE_IDS_FILE, JSON.stringify(ids));
  await closeEngagementDb();
  await closeOrgDb();
});
