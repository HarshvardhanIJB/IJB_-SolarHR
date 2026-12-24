import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedExpensesForTest } from '@solarhr/module-expenses/testing';
import { seedTimesheets } from './seed';

export { addEmployeeLogin, grantRole } from '@solarhr/module-leave/testing';
export {
  createTeamFixture,
  removeTeamFixture,
  type TeamFixture,
} from '@solarhr/module-period-close/testing';

/**
 * Adds everything timesheets need to a seeded test database: attendance, leave, period close and
 * the expense register with its demo projects, then this package's permissions, workflow, settings,
 * demo departments and project details.
 */
export async function seedTimesheetsForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedExpensesForTest(t, options);
  return seedTimesheets(t.client.db, t.orgId, options);
}
