/*
 * Whether a failed apply is worth trying again by itself: the database was busy, locked, restarting
 * or out of reach. A rule that said no, a constraint or anything unknown is not.
 */

/** PostgreSQL SQLSTATE codes (and whole classes) that pass with time. */
const SQLSTATES = new Set([
  '40001', // serialization failure
  '40P01', // deadlock
  '55P03', // lock not available
  '57014', // statement cancelled (timeout)
  '57P01', // server shutting down
  '57P02',
  '57P03', // server starting up
]);
const CLASSES = ['08', '53']; // connection exceptions; out of resources
const NETWORK = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENETUNREACH']);
const MESSAGES =
  /connection terminated|timeout exceeded when trying to connect|terminating connection/i;

export function isTransientError(error: unknown): boolean {
  // The query layer wraps the driver's error as its cause.
  for (let at: unknown = error, depth = 0; at && depth < 5; depth += 1) {
    const { code, message, cause } = at as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof code === 'string') {
      if (SQLSTATES.has(code) || NETWORK.has(code)) return true;
      if (/^[0-9A-Z]{5}$/.test(code)) return CLASSES.includes(code.slice(0, 2));
    }
    if (typeof message === 'string' && MESSAGES.test(message)) return true;
    at = cause;
  }
  return false;
}
