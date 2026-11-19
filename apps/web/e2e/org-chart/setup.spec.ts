import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { CHART_ADMIN_STATE } from './env';
import { closeChartDb, restoreChartSeed } from './support';

/** Starts the chart tests from the demo organisation and signs in the HR administrator they share. */
setup('restore the demo organisation and sign in', async ({ context, baseURL }) => {
  await restoreChartSeed();
  await closeChartDb();
  await closeOrgDb();
  await signInAs(context, baseURL!, 'Nisha Demo-Chart', ['hr_admin']);
  await context.storageState({ path: CHART_ADMIN_STATE });
});
