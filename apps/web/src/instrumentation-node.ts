/* The Node half of `instrumentation.ts`: what the server does once when it starts. */

/** How long start-up waits for a waking database. */
const STARTUP_DATABASE_WAIT_MS = 90_000;

export interface RegisterOptions {
  /** Test hook: how long to wait for the database (default 90 s). */
  databaseWaitMs?: number;
  /** Test hook: first and largest wait between tries. */
  retryDelayMs?: { first: number; max: number };
}

export async function registerNode(options: RegisterOptions): Promise<void> {
  const { exitOnBadConfig, stopProcess } = await import('@solarhr/core');
  exitOnBadConfig('web app');
  if (process.env['DEMO_MODE'] !== 'true') return;
  const waitMs = options.databaseWaitMs ?? STARTUP_DATABASE_WAIT_MS;
  let failure: string | undefined;
  try {
    const { assertDemoDatabase, getEnv } = await import('@solarhr/core');
    const { createDb } = await import('@solarhr/db');
    // A short-lived pool of its own: its connect retries (refused, timed out, starting up) for the
    // whole wait, and a statement that reaches the database is never repeated.
    const client = createDb(getEnv().DATABASE_URL, {
      max: 1,
      connectionTimeoutMillis: 10_000,
      connectRetryMillis: waitMs,
      ...(options.retryDelayMs ? { connectRetryDelayMs: options.retryDelayMs } : {}),
      activityLabel: 'web',
    });
    try {
      await assertDemoDatabase(client.db);
    } finally {
      await client.close().catch(() => undefined);
    }
    console.info('[web] demo mode: database is marked as a demo database');
  } catch (error) {
    failure = await describeStartFailure(error, waitMs);
  }
  if (failure) stopProcess(failure);
}

async function describeStartFailure(error: unknown, waitMs: number): Promise<string> {
  const { DemoInterlockError } = await import('@solarhr/core');
  // No marker: the database answered, so waiting would not change it. Stop at once.
  if (error instanceof DemoInterlockError) return `[web] stopping: ${error.message}`;
  const { isConnectionError } = await import('@solarhr/db');
  if (isConnectionError(error)) {
    return `[web] stopping: the database did not answer for ${Math.round(waitMs / 1000)} seconds. The host restarts this service; if it keeps happening, check that the Postgres service is deployed and awake.`;
  }
  console.error(error);
  const name = (error as { name?: string }).name ?? 'error';
  const code = (error as { code?: string }).code;
  return `[web] stopping: start-up failed (${name}${code ? ` ${code}` : ''}; the error is printed just above). The host restarts this service.`;
}
