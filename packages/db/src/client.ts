import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index';

export interface DbClientOptions {
  max?: number;
}

export function createDb(connectionString: string, options: DbClientOptions = {}) {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: 3000,
  });
  const db = drizzle(pool, { schema });

  async function ping(): Promise<{ latencyMs: number }> {
    const started = performance.now();
    await pool.query('select 1');
    return { latencyMs: Math.round(performance.now() - started) };
  }

  return { db, pool, ping, close: () => pool.end() };
}

export type DbClient = ReturnType<typeof createDb>;
