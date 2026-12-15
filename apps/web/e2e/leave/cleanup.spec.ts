import { test as teardown } from '@playwright/test';
import { restoreClocks } from './support';

/**
 * Runs after every other leave project, whether or not they passed (it is the teardown of
 * `leave-setup`): puts the leave and attendance clock files back exactly as the setup found them. The
 * last project does the same when it runs; this covers a group that failed half-way.
 */
teardown('put the leave and attendance clocks back', () => {
  restoreClocks();
});
