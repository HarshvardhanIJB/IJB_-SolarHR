/*
 * Runs once when the server starts. The demo interlock: with DEMO_MODE=true the server refuses to
 * start unless the database is marked as a demo database (written by the release step on an empty
 * database, see packages/core/src/auth/demo-marker.ts), so demo mode cannot run against real data.
 * Does nothing at all (and opens no connection) when DEMO_MODE is off.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env['DEMO_MODE'] !== 'true') return;
  const { assertDemoDatabase } = await import('@solarhr/core');
  const { getDb } = await import('./server/db');
  await assertDemoDatabase(getDb().db);
  console.info('[web] demo mode: database is marked as a demo database');
}
