import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import pg from 'pg';
import * as schema from './schema/index';

export interface DbClientOptions {
  max?: number;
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
    connectionTimeoutMillis: 3000,
  });
  const db: Database = drizzle(pool, { schema });

  async function ping(): Promise<{ latencyMs: number }> {
    const started = performance.now();
    await pool.query('select 1');
    return { latencyMs: Math.round(performance.now() - started) };
  }

  return { db, pool, ping, close: () => pool.end() };
}

export type DbClient = ReturnType<typeof createDb>;
