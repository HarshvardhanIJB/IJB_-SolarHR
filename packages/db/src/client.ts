import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import pg from 'pg';
import { retryConnect } from './connection-retry';
import * as schema from './schema/index';

export interface DbClientOptions {
  max?: number;
  /** Close a connection that has been idle this long (pg default 10 s). */
  idleTimeoutMillis?: number;
  /** Fail a connect that takes longer (default 3 s; a database waking from sleep needs longer). */
  connectionTimeoutMillis?: number;
  /**
   * Log one line when the pool goes from no connections to one and back ("[label] database
   * connections: 0"), so a host's sleeping can be watched in the logs.
   */
  activityLabel?: string;
  /**
   * A connect that fails because the database is not answering (refused, timed out, still starting
   * up: a host's sleeping database waking) is tried again for about this long before the query fails.
   * Only the connect is retried, never a statement. Off when not set. One plain line per retry is
   * logged, prefixed with `activityLabel` (default "db").
   */
  connectRetryMillis?: number;
  /** First and largest wait between those tries (default 0.5 s and 5 s; shorter in tests). */
  connectRetryDelayMs?: { first: number; max: number };
}

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
export type Transaction = PgTransaction<
  NodePgQueryResultHKT,
  Schema,
  ExtractTablesWithRelations<Schema>
>;
/** Anything that can run a query: the database or an open transaction. */
export type Executor = Database | Transaction;

export function createDb(connectionString: string, options: DbClientOptions = {}) {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 3000,
    ...(options.idleTimeoutMillis === undefined
      ? {}
      : { idleTimeoutMillis: options.idleTimeoutMillis }),
  });
  if (options.activityLabel) {
    const label = options.activityLabel;
    pool.on('connect', () => {
      if (pool.totalCount === 1) console.info(`[${label}] database connections: opened (active)`);
    });
    pool.on('remove', () => {
      if (pool.totalCount === 0) console.info(`[${label}] database connections: 0 (idle)`);
    });
  }
  if (options.connectRetryMillis) {
    const totalMs = options.connectRetryMillis;
    const label = options.activityLabel ?? 'db';
    const log = (line: string) => console.info(`[${label}] ${line}`);
    const delays = options.connectRetryDelayMs
      ? {
          firstDelayMs: options.connectRetryDelayMs.first,
          maxDelayMs: options.connectRetryDelayMs.max,
        }
      : {};
    // `pool.query` and `pool.connect()` (transactions) both come through `connect`, in its callback
    // or promise form, so wrapping it covers every query.
    const connect = pool.connect.bind(pool) as (cb?: unknown) => unknown;
    (pool as unknown as { connect: (cb?: unknown) => unknown }).connect = (cb?: unknown) => {
      if (typeof cb !== 'function')
        return retryConnect(() => connect() as Promise<unknown>, { totalMs, log, ...delays });
      const done = cb as (err?: unknown, client?: unknown, release?: unknown) => void;
      retryConnect(
        () =>
          new Promise<{ client: unknown; release: unknown }>((resolve, reject) => {
            connect((err: unknown, client: unknown, release: unknown) =>
              err ? reject(err) : resolve({ client, release }),
            );
          }),
        { totalMs, log, ...delays },
      ).then(
        ({ client, release }) => done(undefined, client, release),
        (error: unknown) => done(error),
      );
      return undefined;
    };
  }
  const db: Database = drizzle(pool, { schema });

  async function ping(): Promise<{ latencyMs: number }> {
    const started = performance.now();
    await pool.query('select 1');
    return { latencyMs: Math.round(performance.now() - started) };
  }

  return { db, pool, ping, close: () => pool.end() };
}

export type DbClient = ReturnType<typeof createDb>;
