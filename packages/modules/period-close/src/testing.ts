import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedPeriodClose } from './seed';

export { addEmployeeLogin, grantRole } from '@solarhr/module-leave/testing';
export {
  TEAM_KEYS,
  TEST_PERIOD,
  addWorkedDay,
  createChainFixture,
  createTeamFixture,
  removeTeamFixture,
  teamNames,
  workingDays,
  type ChainFixture,
  type TeamFixture,
  type TeamKey,
} from './fixture';

/**
 * Adds everything period close needs to a seeded test database: the statutory rule packs, attendance
 * and leave (their permissions, workflows, policy and the day engine's shifts and roster), then this
 * package's permissions, workflows, overtime policy with demo values and a demo cycle per entity.
 */
export async function seedPeriodCloseForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  await seedLeaveForTest(t, options);
  return seedPeriodClose(t.client.db, t.orgId, options);
}
