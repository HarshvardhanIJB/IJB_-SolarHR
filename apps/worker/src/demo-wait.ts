import { DemoInterlockError, isDemoDatabase, NOT_A_DEMO_MESSAGE } from '@solarhr/core';
import { createDb } from '@solarhr/db';

/*
 * First deploy: the worker and the web service start together, and the worker can be up before the
 * web service's release step has marked the database as a demo. The lock stays exactly as strict (no
 * queue, sender or demo behaviour starts without the marker), but instead of exiting at once, which
 * makes the host restart it in a loop, the worker waits: it checks again every 30 seconds for up to
 * 15 minutes, and only then exits with the usual error. A marked database starts at once.
 */

export const DEMO_WAIT_INTERVAL_MS = 30_000;
export const DEMO_WAIT_LIMIT_MS = 15 * 60_000;

export interface DemoWaitOptions {
  intervalMs?: number;
  limitMs?: number;
  /** Test hook: the check (default: open a short-lived connection and look for the marker). */
  isMarked?: () => Promise<boolean>;
  log?: (line: string) => void;
}

async function markerPresent(databaseUrl: string): Promise<boolean> {
  const client = createDb(databaseUrl, { max: 1, connectionTimeoutMillis: 30_000 });
  try {
    return await isDemoDatabase(client.db);
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** Resolves once the database carries the demo marker; throws the interlock error after the limit. */
export async function waitForDemoMarker(
  databaseUrl: string,
  options: DemoWaitOptions = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? DEMO_WAIT_INTERVAL_MS;
  const limitMs = options.limitMs ?? DEMO_WAIT_LIMIT_MS;
  const log = options.log ?? ((line: string) => console.info(line));
  const check = options.isMarked ?? (() => markerPresent(databaseUrl));
  const started = Date.now();
  let announced = false;
  for (;;) {
    // A database that is not reachable yet (it may be waking, or still being created) counts as "not yet".
    const marked = await check().catch(() => false);
    if (marked) return;
    if (Date.now() - started >= limitMs) throw new DemoInterlockError(NOT_A_DEMO_MESSAGE);
    if (!announced) {
      log('[worker] waiting for the release step to prepare the demo database');
      announced = true;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
