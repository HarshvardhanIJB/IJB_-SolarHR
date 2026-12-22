import { test as teardown } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { closePerformanceDb, removePerformanceData, restoreServerClock } from './support';

/**
 * Runs after every other goals, reviews and feedback project, whether or not they passed (it is the
 * teardown of `goals-setup`): removes this package's entity, seats, people, goals, cycles, reviews and
 * feedback, and puts the clock file back, so no cycle of ours turns up in another package's lists.
 */
teardown('remove the team, the goals and the cycles of the performance tests', async () => {
  await removePerformanceData();
  restoreServerClock();
  await closePerformanceDb();
  await closeOrgDb();
});
