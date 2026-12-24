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

import type { RegisterOptions } from './instrumentation-node';

export async function register(options: RegisterOptions = {}): Promise<void> {
  // Next compiles this file for the Edge runtime too. Only a condition it can decide while bundling
  // keeps the Node half (and `node:crypto` behind it) out of that bundle: not an early return.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNode } = await import('./instrumentation-node');
    await registerNode(options);
  }
}
