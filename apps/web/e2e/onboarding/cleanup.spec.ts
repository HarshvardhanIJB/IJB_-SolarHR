import { test as teardown } from '@playwright/test';
import { closeOnboardingDb, restoreOnboardingData } from './support';

/**
 * Runs after every other onboarding project, whether or not they passed (it is the teardown of
 * `onboarding-setup`): removes this package's seat, opening, cases and people again, so the other packages'
 * set-up (which clears seats it does not know) and screens never meet them.
 */
teardown('remove the seat, opening, cases and people of the onboarding tests', async () => {
  await restoreOnboardingData();
  await closeOnboardingDb();
});
