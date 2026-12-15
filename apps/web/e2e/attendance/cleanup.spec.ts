import { test as teardown } from '@playwright/test';
import { restoreServerClock } from './clock';

/**
 * Runs after every other attendance project, whether or not they passed (it is the teardown of
 * `attendance-setup`): puts the attendance clock file back exactly as the setup found it. The last
 * project does the same when it runs; this covers a group that failed half-way.
 */
teardown('put the attendance clock back', () => {
  restoreServerClock();
});
