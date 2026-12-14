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
 * Phones for sign-ins and candidates made by test helpers: never equal, and never "near" either.
 * Recruitment suggests two candidates as one person when their numbers differ in exactly one digit
 * (`phoneTypo` in recruitment's candidates/matching.ts), so consecutive numbers would make every
 * helper-made candidate a suggested duplicate of the last. Tests also make a near number on purpose
 * by changing one digit of a helper's number; that number must stay near only to the one it came from.
 *
 * Guarantee:
 * - Any two numbers handed out differ in at least three of their ten digits, so a number one digit
 *   away from one of them is never equal or near to another.
 * - Every number handed out differs in at least two digits from every seeded phone and every fixed
 *   phone the tests type.
 *
 * How:
 * - The shape is +91 9000 a b c d s t. It is invented, beside the +91 90000 block that the seeds and
 *   the tests' fixed phones use.
 * - a and b are 8 or 9. Every seeded and fixed phone has 0 in a's place and 0 to 7 in b's place:
 *   staff 0 0, people 0 1, and each package its own 0 2 to 0 7. So each number differs from all of
 *   them in a and in b. A new fixed test phone must keep that shape.
 * - c and d are any digit. s = (a + b + c + d) mod 11 and t = (a + 2b + 3c + 4d) mod 11; a choice of
 *   a, b, c, d whose s or t would be 10 is skipped. Read as numbers mod 11, the valid numbers form a
 *   code whose check columns (1 1) (1 2) (1 3) (1 4) (-1 0) (0 -1) are pairwise independent, so two
 *   different numbers differ in at least three places.
 * - That leaves TEST_PHONE_COUNT numbers (about 330). The counter is a sequence in the database
 *   itself, so two helpers, two files or two processes on one database never draw the same one. It
 *   goes round again at the end and skips a number still on file.
 */
const TEST_PHONES: readonly string[] = (() => {
  const out: string[] = [];
  for (const a of [8, 9])
    for (const b of [8, 9])
      for (let c = 0; c < 10; c += 1)
        for (let d = 0; d < 10; d += 1) {
          const s = (a + b + c + d) % 11;
          const t = (a + 2 * b + 3 * c + 4 * d) % 11;
          if (s < 10 && t < 10) out.push(`+919000${a}${b}${c}${d}${s}${t}`);
        }
  return out;
})();
export const TEST_PHONE_COUNT = TEST_PHONES.length;
const TEST_PHONE_SEQUENCE = 'test_login_phone_code_seq';

/** The n-th test phone (0 to TEST_PHONE_COUNT - 1), by the rule above. */
export function testPhoneAt(n: number): string {
  const phone = Number.isInteger(n) ? TEST_PHONES[n] : undefined;
  if (!phone) throw new RangeError('No test phone has this number');
  return phone;
}

/** A `pg` pool or client. */
interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The next test phone in this database (see the guarantee above); skips one already on file. */
export async function nextTestPhone(pool: Queryable): Promise<string> {
  // Made once per database, under a lock (two first callers would otherwise race on the catalog).
  await pool.query(`do $$
    begin
      perform pg_advisory_xact_lock(hashtext('${TEST_PHONE_SEQUENCE}'));
      if to_regclass('${TEST_PHONE_SEQUENCE}') is null then
        create sequence ${TEST_PHONE_SEQUENCE} minvalue 0 maxvalue ${TEST_PHONE_COUNT - 1} start 0 cycle;
      end if;
    end $$`);
  for (let tries = 0; tries < TEST_PHONE_COUNT; tries += 1) {
    const { rows } = await pool.query(`select nextval('${TEST_PHONE_SEQUENCE}')::int as n`);
    const phone = testPhoneAt((rows[0] as { n: number }).n);
    const { rows: taken } = await pool.query(`select 1 from users where phone_number = $1`, [
      phone,
    ]);
    if (taken.length === 0) return phone;
  }
  throw new Error('No free test phone left in this database');
}
