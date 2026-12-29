import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { AUTO_ADMIN_STATE, SUFFIX } from './env';
import { removeAutomationData } from './support';

setup('remove earlier data and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(AUTO_ADMIN_STATE), { recursive: true });
  await removeAutomationData();
  // Another package's tests may have reset roles: the module's grants and workflow, idempotent.
  execFileSync('pnpm', ['--filter', '@solarhr/module-automation', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL: baseURL!,
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  await signInAs(context, baseURL!, `Asha ${SUFFIX}`, ['admin']);
  await context.storageState({ path: AUTO_ADMIN_STATE });
  await context.close();
  await closeOrgDb();
});
