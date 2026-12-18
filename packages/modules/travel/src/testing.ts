import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedExpensesForTest } from '@solarhr/module-expenses/testing';
import { seedTravel } from './seed';

export {
  addEmployeeLogin,
  createPayrollTeam,
  grantRole,
  type PayrollTeam,
} from '@solarhr/module-expenses/testing';

/**
 * Adds everything the travel module needs to a seeded test database: everything the expenses module
 * seeds (payroll run, expense categories and policy with the `FARE` category), then this package's
 * permissions, approval workflow, serial format and travel policy with demo values.
 */
export async function seedTravelForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedExpensesForTest(t, options);
  return seedTravel(t.client.db, t.orgId, options);
}
