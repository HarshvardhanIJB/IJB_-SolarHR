import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedPayrollRunForTest } from '@solarhr/module-payroll-run/testing';
import { seedExpenses } from './seed';

export {
  addEmployeeLogin,
  createPayrollTeam,
  grantRole,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';

/**
 * Adds everything the expenses module needs to a seeded test database: the payroll run's seeds
 * (statutory rule packs, attendance, leave, period close, compensation, payroll policy), then this
 * package's permissions, workflows, document types, serial format, policy with demo values and the
 * invented categories, projects, cost centres and ledgers.
 */
export async function seedExpensesForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPayrollRunForTest(t, options);
  return seedExpenses(t.client.db, t.orgId, options);
}
