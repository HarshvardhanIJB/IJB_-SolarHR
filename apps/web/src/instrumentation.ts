/*
 * Runs once when the server starts.
 *  1. Configuration: a missing or malformed variable stops the server with one plain block naming the
 *     variables (never their values), so the host marks the deployment failed instead of serving a
 *     half-working site (packages/core/src/config-check.ts).
 *  2. The demo interlock: with DEMO_MODE=true the server refuses to start unless the database is
 *     marked as a demo database (written by the release step on an empty database, see
 *     packages/core/src/auth/demo-marker.ts), so demo mode cannot run against real data. Opens no
 *     connection when DEMO_MODE is off.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { exitOnBadConfig } = await import('@solarhr/core');
  exitOnBadConfig('web app');
  if (process.env['DEMO_MODE'] !== 'true') return;
  const { assertDemoDatabase } = await import('@solarhr/core');
  const { getDb } = await import('./server/db');
  await assertDemoDatabase(getDb().db);
  console.info('[web] demo mode: database is marked as a demo database');
}
