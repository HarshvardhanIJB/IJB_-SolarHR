import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createDb } from './client';
import { createTestDatabase, isDatabaseReachable, type TestDatabase } from './testing';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr';
const available = await isDatabaseReachable(baseUrl);
if (!available && process.env['TEST_REQUIRE_DB'] === 'true') {
  throw new Error('TEST_REQUIRE_DB=true but Postgres is unreachable');
}

/** The web app's quiet pool: idle connections are closed quickly, so a sleeping host can sleep the database. */
describe.skipIf(!available)('database pool when idle', () => {
  let t: TestDatabase;
  let observer: pg.Client;
  const APP = 'solarhr-pool-test';

  const connections = async () =>
    Number(
      (
        await observer.query<{ n: string }>(
          'select count(*)::text as n from pg_stat_activity where datname = $1 and application_name = $2',
          [t.name, APP],
        )
      ).rows[0]?.n ?? 0,
    );

  beforeAll(async () => {
    t = await createTestDatabase(baseUrl, { migrate: false });
    const base = new URL(t.url);
    base.pathname = '/postgres';
    observer = new pg.Client({ connectionString: base.toString() });
    await observer.connect();
  });
  afterAll(async () => {
    await observer?.end();
    await t?.drop();
  });

  it('holds no connection shortly after the last query, and logs when it goes idle and active', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    process.env['PGAPPNAME'] = APP;
    const client = createDb(t.url, {
      idleTimeoutMillis: 300,
      connectionTimeoutMillis: 5000,
      activityLabel: 'web',
    });
    try {
      await client.ping();
      expect(await connections()).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(client.pool.totalCount).toBe(0);
      expect(await connections()).toBe(0);
      // The next request opens one again.
      await client.ping();
      expect(await connections()).toBe(1);
      const lines = log.mock.calls.map((call) => String(call[0]));
      expect(lines).toContain('[web] database connections: opened (active)');
      expect(lines).toContain('[web] database connections: 0 (idle)');
    } finally {
      delete process.env['PGAPPNAME'];
      log.mockRestore();
      await client.close();
    }
  });

  it('without the new options it behaves as before (3 s connect timeout, pg default idle time)', async () => {
    const client = createDb(t.url);
    try {
      expect(client.pool.options.connectionTimeoutMillis).toBe(3000);
      expect(client.pool.options.idleTimeoutMillis).toBe(10000);
      expect(client.pool.options.max).toBe(10);
    } finally {
      await client.close();
    }
  });
});
