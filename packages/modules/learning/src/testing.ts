import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedLearning } from './seed';

export {
  addEmployeeLogin,
  createTeamFixture,
  grantRole,
  removeTeamFixture,
  type TeamFixture,
} from '@solarhr/module-period-close/testing';

/**
 * Adds what the learning module needs to a seeded test database: the roles' permissions, settings,
 * document types and starting catalogue. The period-close fixtures (re-exported above) give a
 * reporting line of seats and people.
 */
export async function seedLearningForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  return seedLearning(t.client.db, t.orgId);
}
