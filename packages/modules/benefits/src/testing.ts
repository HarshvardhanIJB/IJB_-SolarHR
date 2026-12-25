import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedPayrollRunForTest } from '@solarhr/module-payroll-run/testing';
import { seedBenefits } from './seed';

export {
  addEmployeeLogin,
  createPayrollTeam,
  grantRole,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';

/** The payroll run's seeds, then this module's reference data. */
export async function seedBenefitsForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPayrollRunForTest(t, options);
  return seedBenefits(t.client.db, t.orgId);
}
