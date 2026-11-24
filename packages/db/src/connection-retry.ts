/*
 * A database on a host that puts idle services to sleep may not answer for the first half minute after
 * a wake: the connection is refused, times out, or Postgres says "the database system is starting up".
 * That is not an error in the request, so a connect that fails this way is tried again for a bounded
 * time. Only the CONNECT is retried: once a connection exists, a statement is never repeated (it may
 * already have reached the database). Everything else (a wrong password, a missing database, a bad
 * query) fails at once.
 */

const RETRYABLE_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  // Postgres: the database system is starting up / shutting down / in recovery.
  '57P03',
]);

const RETRYABLE_MESSAGES = [
  'the database system is starting up',
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'Connection terminated unexpectedly',
];

/** True when the error means "the database did not answer (yet)", looking through wrapped causes. */
export function isConnectionError(error: unknown, depth = 0): boolean {
  if (error === null || typeof error !== 'object' || depth > 4) return false;
  const e = error as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
  if (typeof e.code === 'string' && RETRYABLE_CODES.has(e.code)) return true;
  if (typeof e.message === 'string' && RETRYABLE_MESSAGES.some((m) => e.message === m)) return true;
  // A host name with several addresses (IPv6 and IPv4) fails with an AggregateError of the attempts.
  if (Array.isArray(e.errors) && e.errors.length > 0) {
    if (e.errors.every((inner) => isConnectionError(inner, depth + 1))) return true;
  }
  return e.cause !== undefined && isConnectionError(e.cause, depth + 1);
}

export interface ConnectRetryOptions {
  /** Keep trying for about this long (an attempt in progress is not cut short). */
  totalMs: number;
  /** First wait between attempts (default 500 ms), doubling up to `maxDelayMs` (default 5 s). */
  firstDelayMs?: number;
  maxDelayMs?: number;
  /** One plain line per retry. */
  log?: (line: string) => void;
  /** Test hooks. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Runs `attempt` again while it fails with a connection error, until `totalMs` has passed. */
export async function retryConnect<T>(
  attempt: () => Promise<T>,
  options: ConnectRetryOptions,
): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxDelay = options.maxDelayMs ?? 5_000;
  const started = now();
  let delay = options.firstDelayMs ?? 500;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (!isConnectionError(error)) throw error;
      const remaining = options.totalMs - (now() - started);
      if (remaining <= 0) throw error;
      options.log?.('database not answering yet, trying again');
      await sleep(Math.min(delay, remaining));
      delay = Math.min(delay * 2, maxDelay);
    }
  }
}
