/*
 * Runs once when the server starts.
 *  1. Configuration: a missing or malformed variable stops the server with one plain block naming the
 *     variables (never their values), so the host marks the deployment failed instead of serving a
 *     half-working site (packages/core/src/config-check.ts).
 *  2. The demo interlock: with DEMO_MODE=true the server refuses to start unless the database is
 *     marked as a demo database (written by the release step on an empty database, see
 *     packages/core/src/auth/demo-marker.ts), so demo mode cannot run against real data. Opens no
 *     connection when DEMO_MODE is off.
 *     On a host that sleeps its database, the web service can start while the database is still
 *     waking: the marker read waits for it (a refused or timed-out connect, or "starting up", is tried
 *     again for about 90 seconds, one plain line per try). A database that answers and has no marker
 *     stops at once, with no retry.
 *  3. Never a dead server: if the start-up check cannot finish for any reason, one plain line is
 *     printed and the process exits non-zero, so the host restarts the container. A failed
 *     `register()` would otherwise leave a server that answers 500 to everything and never restarts.
 */

/** How long start-up waits for a waking database. */
const STARTUP_DATABASE_WAIT_MS = 90_000;

export interface RegisterOptions {
  /** Test hook: how long to wait for the database (default 90 s). */
  databaseWaitMs?: number;
  /** Test hook: first and largest wait between tries. */
  retryDelayMs?: { first: number; max: number };
}

export async function register(options: RegisterOptions = {}): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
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
