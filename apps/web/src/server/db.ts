import { getEnv } from '@solarhr/core';
import { createDb, type DbClient } from '@solarhr/db';

// Reuse one pool across hot reloads in development.
const globalForDb = globalThis as unknown as { solarhrDb?: DbClient };

export function getDb(): DbClient {
  globalForDb.solarhrDb ??= createDb(getEnv().DATABASE_URL);
  return globalForDb.solarhrDb;
}
