import { getEnv, registerConfiguredSenders } from '@solarhr/core';
import { createDb, type DbClient } from '@solarhr/db';

// Reuse one pool across hot reloads in development.
const globalForDb = globalThis as unknown as { solarhrDb?: DbClient };

export function getDb(): DbClient {
  if (!globalForDb.solarhrDb) {
    const env = getEnv();
    // Quiet when idle: close idle connections quickly (a host cannot put the database to sleep
    // while one is open), allow a sleeping database time to wake (a connect that is refused or times
    // out is tried again for up to 30 s, never a statement), and log when the pool is empty.
    globalForDb.solarhrDb = env.QUIET_WHEN_IDLE
      ? createDb(env.DATABASE_URL, {
          idleTimeoutMillis: 5_000,
          connectionTimeoutMillis: 10_000,
          connectRetryMillis: 30_000,
          activityLabel: 'web',
        })
      : createDb(env.DATABASE_URL);
    // The web app sends one thing itself, a new account's invitation; everything else goes through
    // the worker. Registers nothing on a demo site or where no channel is set up.
    registerConfiguredSenders(env);
  }
  return globalForDb.solarhrDb;
}
