import { getEnv } from '@solarhr/core';

/*
 * "Someone is here." With QUIET_WHEN_IDLE on, the worker only runs while the web app keeps telling
 * it so (see apps/worker/src/quiet.ts). The web app calls this on signed-in activity and whenever
 * work is queued (a signed-in change). The call is throttled, never awaited, and a failure is
 * simply retried by the next activity: the page never waits for the worker, and the web app sends
 * nothing at all when nobody is using the site (no timers).
 */

export type SignalKind = 'activity' | 'queued';

export interface WorkerSignalOptions {
  url: string;
  token: string;
  /** Minimum time between calls for ordinary activity. */
  activityGapMs?: number;
  /** Minimum time between calls when work was queued (the worker should start promptly). */
  queuedGapMs?: number;
  /** After a failed call, wait this long before trying again. */
  retryGapMs?: number;
  /** A gap longer than this since the last good call means the worker may have been asleep. */
  assumedAsleepAfterMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}

export interface WorkerSignal {
  signal(kind: SignalKind): void;
  /** Resolves when no call is in flight (tests). */
  settled(): Promise<void>;
}

export function createWorkerSignal(options: WorkerSignalOptions): WorkerSignal {
  const now = options.now ?? Date.now;
  const doFetch = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.info(line));
  const activityGap = options.activityGapMs ?? 60_000;
  const queuedGap = options.queuedGapMs ?? 5_000;
  const retryGap = options.retryGapMs ?? 10_000;
  const asleepAfter = options.assumedAsleepAfterMs ?? 5 * 60_000;
  const endpoint = `${options.url.replace(/\/+$/, '')}/wake`;

  let lastOk = Number.NEGATIVE_INFINITY;
  let lastAttempt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | undefined;

  async function call(): Promise<void> {
    const attemptedAt = now();
    lastAttempt = attemptedAt;
    try {
      const response = await doFetch(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`status ${response.status}`);
      if (attemptedAt - lastOk > asleepAfter) log('[web] active: told the worker someone is here');
      lastOk = attemptedAt;
    } catch (error) {
      log(`[web] could not reach the worker (${error instanceof Error ? error.message : 'error'})`);
    }
  }

  return {
    signal(kind) {
      if (inFlight) return;
      const at = now();
      if (at - lastAttempt < retryGap && lastAttempt > lastOk) return;
      const gap = kind === 'queued' ? queuedGap : activityGap;
      if (at - lastOk < gap) return;
      inFlight = call().finally(() => {
        inFlight = undefined;
      });
    },
    settled: async () => {
      await inFlight;
    },
  };
}

const globalForSignal = globalThis as unknown as { solarhrWorkerSignal?: WorkerSignal | null };

/** The deployment's signal, or null when the quiet switch is off (the default). */
function deploymentSignal(): WorkerSignal | null {
  if (globalForSignal.solarhrWorkerSignal !== undefined) return globalForSignal.solarhrWorkerSignal;
  const env = getEnv();
  globalForSignal.solarhrWorkerSignal =
    env.QUIET_WHEN_IDLE && env.WORKER_URL && env.WORKER_WAKE_TOKEN
      ? createWorkerSignal({ url: env.WORKER_URL, token: env.WORKER_WAKE_TOKEN })
      : null;
  return globalForSignal.solarhrWorkerSignal;
}

/** Tells the worker someone is here. Does nothing unless QUIET_WHEN_IDLE is on. Never throws. */
export function signalWorker(kind: SignalKind): void {
  try {
    deploymentSignal()?.signal(kind);
  } catch {
    // Never let the wake call break a request.
  }
}
