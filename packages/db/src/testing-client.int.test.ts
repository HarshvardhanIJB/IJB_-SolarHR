import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from './client';
import { isConnectionError } from './connection-retry';
import {
  createTestClient,
  createWakingDatabase,
  isDatabaseReachable,
  TEST_CONNECT_TIMEOUT_MS,
  type WakingDatabase,
} from './testing';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr';
const available = await isDatabaseReachable(baseUrl);
if (!available && process.env['TEST_REQUIRE_DB'] === 'true') {
  throw new Error('TEST_REQUIRE_DB=true but Postgres is unreachable');
}

/** The tests' own database client, against a database whose connections are slow to open. */
describe.skipIf(!available)('the database client of tests', () => {
  let slow: WakingDatabase | undefined;
  afterEach(async () => {
    await slow?.close();
    slow = undefined;
  });
  /** A proxy to the real database that answers each new connection only after `ms`. */
  const answeringAfter = async (ms: number) => {
    slow = await createWakingDatabase(baseUrl, { answerAfterMs: ms });
    await slow.wake();
    return slow.url;
  };
  const failure = (work: Promise<unknown>): Promise<Error> =>
    work.then(
      () => {
        throw new Error('It connected.');
      },
      (error: Error) => error,
    );

  it('waits for a connection that takes longer to open than the application allows', async () => {
    const url = await answeringAfter(3_500);
    const app = createDb(url, { max: 1 });
    const test = createTestClient(url, { max: 1 });
    try {
      const [refused, answered] = await Promise.all([
        failure(app.pool.query('select 1')),
        test.pool.query<{ one: number }>('select 1 as one'),
      ]);
      expect(isConnectionError(refused) || /timeout/.test(refused.message)).toBe(true);
      expect(answered.rows).toEqual([{ one: 1 }]);
      expect(test.pool.options.connectionTimeoutMillis).toBe(TEST_CONNECT_TIMEOUT_MS);
    } finally {
      await app.close();
      await test.close();
    }
  }, 20_000);

  it('tells a pool with nothing free from a connection that was slow to open', async () => {
    const full = createTestClient(baseUrl, { max: 1, connectionTimeoutMillis: 300 });
    const held = await full.pool.connect();
    try {
      // In both forms of connect: a query's callback and a transaction's promise.
      for (const work of [() => full.pool.query('select 1'), () => full.pool.connect()]) {
        const error = await failure(work());
        expect(error.message).toBe(
          'timeout exceeded when trying to connect (pool: total 1 of 1, idle 0, waiting 0)',
        );
        // Code that asks whether an error is the connection's still finds the driver's own.
        expect(isConnectionError(error)).toBe(true);
      }
    } finally {
      held.release();
      await full.close();
    }

    const url = await answeringAfter(2_000);
    const roomy = createTestClient(url, { max: 5, connectionTimeoutMillis: 300 });
    try {
      const error = await failure(roomy.pool.connect());
      expect(error.message).toMatch(/\(pool: total [01] of 5, idle 0, waiting 0\)$/);
    } finally {
      await roomy.close();
    }
  }, 20_000);
});
