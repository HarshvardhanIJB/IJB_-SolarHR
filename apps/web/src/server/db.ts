import { getEnv } from '@solarhr/core';
import { createDb, type DbClient } from '@solarhr/db';

// Reuse one pool across hot reloads in development.
const globalForDb = globalThis as unknown as { solarhrDb?: DbClient };

export function getDb(): DbClient {
  if (!globalForDb.solarhrDb) {
    const env = getEnv();
    // Quiet when idle: close idle connections quickly (a host cannot put the database to sleep
    // while one is open), allow a sleeping database time to wake, and log when the pool is empty.
    globalForDb.solarhrDb = env.QUIET_WHEN_IDLE
      ? createDb(env.DATABASE_URL, {
          idleTimeoutMillis: 5_000,
          connectionTimeoutMillis: 30_000,
          activityLabel: 'web',
        })
      : createDb(env.DATABASE_URL);
  }
  return globalForDb.solarhrDb;
}
