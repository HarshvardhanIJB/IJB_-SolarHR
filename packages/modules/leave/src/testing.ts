import { seedAttendanceForTest } from '@solarhr/module-attendance/testing';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedLeave } from './seed';

export { addEmployeeLogin, grantRole } from '@solarhr/module-attendance/testing';

/**
 * Adds everything leave needs to a seeded test database: the statutory rule packs, attendance's
 * permissions, shifts and roster (the day engine reads them), then leave's permissions, workflows,
 * invented leave types, policy with demo values and the demo holiday calendar.
 */
export async function seedLeaveForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedAttendanceForTest(t, options);
  return seedLeave(t.client.db, t.orgId, options);
}
