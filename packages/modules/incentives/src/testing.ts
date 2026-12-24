import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedPayrollRunForTest } from '@solarhr/module-payroll-run/testing';
import { seedIncentives, seedIncentivesDemo } from './seed';

export {
  addEmployeeLogin,
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  grantRole,
  removePayrollTeam,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';

/** The payroll run's seeds (rule packs, attendance, leave, period close, compensation, payroll policy), then this module's. */
export async function seedIncentivesForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean; demoSchemes?: boolean } = {},
) {
  await seedPayrollRunForTest(t, options);
  const summary = await seedIncentives(t.client.db, t.orgId);
  if (options.demoSchemes) await seedIncentivesDemo(t.client.db, t.orgId);
  return summary;
}
