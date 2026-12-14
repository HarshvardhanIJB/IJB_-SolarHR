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

/*
 * Phones for sign-ins made by test helpers. They come from one invented block no seed uses
 * (+91 90000 9xxxx; seeded staff use 0xxxx, seeded people 1xxxx) and from a sequence kept in the
 * database itself, so two helpers, two files or two processes on one database never draw the same
 * number. (Four random digits under the unique key on `users.phone_number` collided now and then.)
 */
export const TEST_PHONE_PREFIX = '+91900009';
const TEST_PHONE_SEQUENCE = 'test_login_phone_seq';

/** A `pg` pool or client. */
interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The next unused test phone in this database: `+91900009` and four digits, never repeated. */
export async function nextTestPhone(pool: Queryable): Promise<string> {
  // Made once per database, under a lock (two first callers would otherwise race on the catalog),
  // starting after any number of the block already on file.
  await pool.query(`do $$
    begin
      perform pg_advisory_xact_lock(hashtext('${TEST_PHONE_SEQUENCE}'));
      if to_regclass('${TEST_PHONE_SEQUENCE}') is null then
        execute format('create sequence ${TEST_PHONE_SEQUENCE} minvalue 0 maxvalue 9999 start %s',
          (select coalesce(max(right(phone_number, 4)::int) + 1, 0)
             from users where phone_number ~ '^\\${TEST_PHONE_PREFIX}[0-9]{4}$'));
      end if;
    end $$`);
  for (let tries = 0; tries < 100; tries += 1) {
    const { rows } = await pool.query(
      `select p.phone, exists (select 1 from users u where u.phone_number = p.phone) as taken
         from (select $1 || lpad(nextval('${TEST_PHONE_SEQUENCE}')::text, 4, '0') as phone) p`,
      [TEST_PHONE_PREFIX],
    );
    const row = rows[0] as { phone: string; taken: boolean };
    if (!row.taken) return row.phone;
  }
  throw new Error('No free test phone left in this database');
}
