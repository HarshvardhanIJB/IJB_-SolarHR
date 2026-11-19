import { test as setup } from '@playwright/test';
import { closeOrgDb, resetOrgData } from './db';
import { ADMIN_STATE } from './env';
import { signInAs } from './session';

/**
 * Starts the organisation browser tests from the demo seed (see playwright.config.ts) and signs
 * in the user the screen checks share (an HR administrator; the session is saved to a file).
 */
setup('reset organisation data and sign in', async ({ context, baseURL }) => {
  await resetOrgData();
  await closeOrgDb();
  await signInAs(context, baseURL!, 'Ravi Demo-Admin', ['hr_admin']);
  await context.storageState({ path: ADMIN_STATE });
});
