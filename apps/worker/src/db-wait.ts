import { createDb } from '@solarhr/db';

/*
 * The worker can start (or be woken) while the database is still waking from sleep: the connection is
 * refused or times out, or Postgres says it is starting up. That is not a reason to fail. This waits
 * for the database to answer, trying again with a short growing pause for a bounded time and saying
 * so in one plain line per try; any other error (wrong password, no such database) fails at once.
 * If the database still does not answer, it throws and the caller exits non-zero so the host restarts
 * the container.
 */

export const WORKER_START_DATABASE_WAIT_MS = 90_000;

export interface DatabaseWaitOptions {
  /** Keep trying for about this long. */
  totalMs?: number;
  retryDelayMs?: { first: number; max: number };
}

export async function waitForDatabase(
  databaseUrl: string,
  options: DatabaseWaitOptions = {},
): Promise<void> {
  const client = createDb(databaseUrl, {
    max: 1,
    connectionTimeoutMillis: 10_000,
    connectRetryMillis: options.totalMs ?? WORKER_START_DATABASE_WAIT_MS,
    ...(options.retryDelayMs ? { connectRetryDelayMs: options.retryDelayMs } : {}),
    activityLabel: 'worker',
  });
  try {
    await client.ping();
  } finally {
    await client.close().catch(() => undefined);
  }
}
