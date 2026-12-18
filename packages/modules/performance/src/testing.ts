import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedPerformance } from './seed';

export {
  addEmployeeLogin,
  createTeamFixture,
  grantRole,
  removeTeamFixture,
  type TeamFixture,
} from '@solarhr/module-period-close/testing';

/**
 * Adds what the performance module needs to a seeded test database: the roles' permissions, the
 * goal-change workflow and the invented demo goals. The period-close fixtures (re-exported above)
 * give a reporting line of seats and people to run a cycle on.
 */
export async function seedPerformanceForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  return seedPerformance(t.client.db, t.orgId, options);
}
