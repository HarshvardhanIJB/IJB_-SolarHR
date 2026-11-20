import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { CHART_ADMIN_STATE } from './env';
import { closeChartDb, restoreChartSeed } from './support';

/** Starts the chart tests from the demo organisation and signs in the HR administrator they share. */
setup(
  'restore the demo organisation, sign in and warm the routes',
  async ({ context, baseURL }) => {
    setup.setTimeout(240_000);
    await restoreChartSeed();
    await closeChartDb();
    await closeOrgDb();
    await signInAs(context, baseURL!, 'Nisha Demo-Chart', ['hr_admin']);
    await context.storageState({ path: CHART_ADMIN_STATE });

    // Warm every route the chart tests use so the dev server has compiled them before the first
    // test (a cold server is slow, and slow is not the same as broken).
    const page = await context.newPage();
    for (const path of [
      '/staff/organisation/chart',
      '/staff/organisation/chart?view=outline',
      '/staff/organisation/chart/stress?seats=51',
      '/staff/organisation/headcount',
      '/staff/organisation/headcount/seats?show=open',
      '/staff/organisation/changes',
      '/staff/organisation',
    ]) {
      await page.goto(path, { waitUntil: 'networkidle' });
      await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
    }
    await page.close();
  },
);
