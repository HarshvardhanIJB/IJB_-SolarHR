import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedPayrollRunForTest } from '@solarhr/module-payroll-run/testing';
import { seedLoans } from './seed';

export {
  addEmployeeLogin,
  createPayrollTeam,
  grantRole,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';

/** The payroll run's seeds (rule packs, attendance, leave, period close, compensation, payroll policy), then this module's. */
export async function seedLoansForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPayrollRunForTest(t, options);
  return seedLoans(t.client.db, t.orgId);
}
