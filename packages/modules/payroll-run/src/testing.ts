import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import { seedPeriodCloseForTest } from '@solarhr/module-period-close/testing';
import { seedPayrollRun } from './seed';

export { addEmployeeLogin, grantRole } from '@solarhr/module-period-close/testing';

/**
 * Adds everything the payroll run needs to a seeded test database: the statutory rule packs and
 * period close (with attendance and leave under it), compensation's permissions, workflows and
 * policy packs, then this package's permissions, workflows, payroll policy with demo values, the
 * catalogue of one-offs and a demo pay group per legal entity.
 */
export async function seedPayrollRunForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedPeriodCloseForTest(t, options);
  await seedCompensationForTest(t, options);
  return seedPayrollRun(t.client.db, t.orgId, options);
}
