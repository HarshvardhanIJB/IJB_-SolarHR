import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createTestDatabase, isDatabaseReachable } from './testing';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr';
const available = await isDatabaseReachable(baseUrl);
if (!available && process.env['TEST_REQUIRE_DB'] === 'true') {
  throw new Error('TEST_REQUIRE_DB=true but Postgres is unreachable');
}

/** Stand-ins for leftover templates, named so that no real migrations hash can collide with them. */
describe.skipIf(!available)('test database templates', () => {
  const id = randomBytes(4).toString('hex');
  const unused = `solarhr_tpl_unused_${id}`;
  const unstamped = `solarhr_tpl_unstamped_${id}`;
  const crashed = `solarhr_tpl_crashed_${id}_building_${id}`;
  let admin: pg.Client;

  const note = async (name: string) =>
    (
      await admin.query<{ note: string | null }>(
        `select shobj_description(oid, 'pg_database') as note from pg_database where datname = $1`,
        [name],
      )
    ).rows[0];

  beforeAll(async () => {
    const url = new URL(baseUrl);
    url.pathname = '/postgres';
    admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    for (const name of [unused, unstamped, crashed]) await admin.query(`create database "${name}"`);
    await admin.query(`comment on database "${unused}" is 'last_used=0'`);
  });
  afterAll(async () => {
    for (const name of [unused, unstamped, crashed]) {
      await admin?.query(`drop database if exists "${name}" with (force)`);
    }
    await admin?.end();
  });

  it('drops unused and half-built templates, and starts the day of an unstamped one', async () => {
    const testDb = await createTestDatabase(baseUrl);
    await testDb.drop();
    expect(await note(unused)).toBeUndefined();
    expect(await note(crashed)).toBeUndefined();
    expect((await note(unstamped))?.note).toMatch(/^last_used=\d+$/);
  });
});
