import { describe, expect, it } from 'vitest';
import { createTestDatabase, isDatabaseReachable } from './testing';

/* The watch every test database carries: see testing-watch.ts. */

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr';
const available = await isDatabaseReachable(baseUrl);
if (!available && process.env['TEST_REQUIRE_DB'] === 'true') {
  throw new Error('TEST_REQUIRE_DB=true but Postgres is unreachable');
}

describe.skipIf(!available)('a test database and overlapping queries', () => {
  it('drops quietly after queries of a pool and of one connection in turn', async () => {
    const test = await createTestDatabase(baseUrl, { migrate: false });
    await Promise.all([test.client.pool.query('select 1'), test.client.pool.query('select 2')]);
    const connection = await test.client.pool.connect();
    await connection.query('select 3');
    await connection.query('select 4');
    connection.release();
    await expect(test.drop()).resolves.toBeUndefined();
  });

  it('fails the drop when a query started while its connection was answering another', async () => {
    const test = await createTestDatabase(baseUrl, { migrate: false });
    const connection = await test.client.pool.connect();
    await Promise.all([connection.query('select 5'), connection.query('select 6')]);
    connection.release();
    await expect(test.drop()).rejects.toThrow(/1 query\(ies\) started[\s\S]*select 6/);
  });
});
