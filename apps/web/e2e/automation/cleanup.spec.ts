import { test as teardown } from '@playwright/test';
import { removeAutomationData } from './support';

/** Teardown of `automation-setup`, run whether or not the tests passed. */
teardown('remove the rules and addresses of these tests', async () => {
  await removeAutomationData();
});
