import { createTestDatabase, isDatabaseReachable, type TestDatabase } from '@solarhr/db/testing';
import { getEnv } from './env';
import { loadActor, type Actor } from './access/actor';
import { getFieldCipher } from './crypto/sensitive';
import { seedDemo, seedId, SEED_EMAIL_DOMAIN } from './seed/seed';

/*
 * Test helpers for database-backed tests in any package. Pattern:
 *
 *   import { describe } from 'vitest';
 *   import { databaseTestGate, createSeededTestDatabase } from '@solarhr/core/testing';
 *
 *   const gate = await databaseTestGate();
 *   describe.skipIf(!gate.available)('my service', () => {
 *     let t: SeededTestDatabase;
 *     beforeAll(async () => { t = await createSeededTestDatabase(); });
 *     afterAll(() => t?.drop());
 *     ...
 *   });
 *
 * Each call creates its own database (`solarhr_test_*`), so files, workers and worktrees never
 * share state. With TEST_REQUIRE_DB=true an unreachable server fails instead of skipping.
 */

export async function databaseTestGate(): Promise<{ available: boolean }> {
  const env = getEnv();
  const available = await isDatabaseReachable(env.DATABASE_URL);
  if (!available) {
    if (env.TEST_REQUIRE_DB) throw new Error('TEST_REQUIRE_DB=true but Postgres is unreachable');
    console.warn('Postgres unreachable: skipping database tests (run `pnpm db:up`).');
  }
  return { available };
}

export const TEST_PASSWORD = 'test-password-not-secret';

export interface SeededTestDatabase extends TestDatabase {
  orgId: string;
  /** Id of a seeded user by key: admin, hradmin, hrexec, manager, interviewer, payroll, director, employee, candidate. */
  userId: (key: string) => string;
  email: (key: string) => string;
  /** Id of any seeded row by its seed name, e.g. `department:ENG`, `entity:DHE`. */
  id: (name: string) => string;
  actor: (key: string) => Promise<Actor>;
}

export async function createSeededTestDatabase(): Promise<SeededTestDatabase> {
  const testDb = await createTestDatabase(getEnv().DATABASE_URL);
  const { orgId } = await seedDemo(testDb.client.db, {
    password: TEST_PASSWORD,
    cipher: getFieldCipher(),
  });
  return {
    ...testDb,
    orgId,
    userId: (key) => seedId(`user:${key}`),
    email: (key) => `${key}@${SEED_EMAIL_DOMAIN}`,
    id: seedId,
    actor: (key) => loadActor(testDb.client.db, { orgId, userId: seedId(`user:${key}`) }),
  };
}
