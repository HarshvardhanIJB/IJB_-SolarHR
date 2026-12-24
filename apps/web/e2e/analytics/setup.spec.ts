import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { ANALYTICS_HR_STATE, ANALYTICS_MANAGER_STATE, PEOPLE } from './env';
import { closeAnalyticsDb, makeAnalyticsData, writeEnv } from './support';

/** Signs in an HR administrator and a hiring manager, and writes the data the figures count. */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('make the data and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(240_000);
  const hrContext = await browser.newContext(own(baseURL!));
  await signInAs(hrContext, baseURL!, PEOPLE.hr, ['hr_admin']);
  await hrContext.storageState({ path: ANALYTICS_HR_STATE });
  const managerContext = await browser.newContext(own(baseURL!));
  const manager = await signInAs(managerContext, baseURL!, PEOPLE.manager, ['hiring_manager']);
  await managerContext.storageState({ path: ANALYTICS_MANAGER_STATE });
  await managerContext.close();
  writeEnv(await makeAnalyticsData(manager.id));
  await closeAnalyticsDb();
  await closeOrgDb();

  // Warm the routes so the first real visit does not wait for compilation.
  const page = await hrContext.newPage();
  for (const path of ['/staff/hiring/analytics', '/staff/hiring/analytics/time-to-fill']) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await hrContext.close();
});
