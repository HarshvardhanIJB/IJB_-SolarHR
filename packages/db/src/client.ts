import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import pg from 'pg';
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
  const db: Database = drizzle(pool, { schema });

  async function ping(): Promise<{ latencyMs: number }> {
    const started = performance.now();
    await pool.query('select 1');
    return { latencyMs: Math.round(performance.now() - started) };
  }

  return { db, pool, ping, close: () => pool.end() };
}

export type DbClient = ReturnType<typeof createDb>;
