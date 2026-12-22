import type pg from 'pg';
import { createDb, type DbClient, type DbClientOptions } from './client';

/*
 * The database client of tests: Vitest's throwaway databases and the browser tests. On a busy machine
 * a new connection can take longer than the application's three seconds, and then a test fails for
 * the machine, not for the code. So these wait longer, and when a connect still gives up, the error
 * says how the pool stood, which the driver's own words do not: it says "timeout exceeded" both for a
 * pool with nothing free and for a connection that was slow to open.
 */

export const TEST_CONNECT_TIMEOUT_MS = 15_000;

const GAVE_UP =
  /^(timeout exceeded when trying to connect|timeout expired|Connection terminated due to connection timeout)$/;

/**
 * The same error with the pool's counts. `total` below the limit: a connection was slow to open.
 * `total` at the limit and none idle: every connection is in use, so look for one never given back.
 */
function withCounts(error: unknown, pool: pg.Pool): unknown {
  if (!(error instanceof Error) || !GAVE_UP.test(error.message)) return error;
  return new Error(
    `${error.message} (pool: total ${pool.totalCount} of ${pool.options.max}, idle ${pool.idleCount}, waiting ${pool.waitingCount})`,
    { cause: error },
  );
}

/** `createDb` for tests: longer to connect, and a connect that gives up says how the pool stood. */
export function createTestClient(url: string, options: DbClientOptions = {}): DbClient {
  const client = createDb(url, { connectionTimeoutMillis: TEST_CONNECT_TIMEOUT_MS, ...options });
  const { pool } = client;
  // `pool.query` and transactions both come through `connect`, in its callback or promise form.
  const connect = pool.connect.bind(pool) as (cb?: unknown) => unknown;
  (pool as unknown as { connect: (cb?: unknown) => unknown }).connect = (cb?: unknown) => {
    if (typeof cb !== 'function')
      return (connect() as Promise<unknown>).catch((error: unknown) => {
        throw withCounts(error, pool);
      });
    const done = cb as (err: unknown, connection?: unknown, release?: unknown) => void;
    return connect((err: unknown, connection: unknown, release: unknown) =>
      done(err ? withCounts(err, pool) : err, connection, release),
    );
  };
  return client;
}
