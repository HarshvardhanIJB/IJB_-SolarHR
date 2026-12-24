import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { cleanUp, closeMusterDb, prepare } from './db';
import { HR_LOGIN, HR_STATE, IDS_FILE } from './env';

setup('late arrivals of last month and an HR sign-in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(HR_STATE), { recursive: true });
  await cleanUp();
  writeFileSync(IDS_FILE, JSON.stringify(await prepare()));
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL: baseURL!,
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  await signInAs(context, baseURL!, HR_LOGIN, ['hr_admin']);
  await context.storageState({ path: HR_STATE });
  await context.close();
  await closeMusterDb();
  await closeOrgDb();
});
