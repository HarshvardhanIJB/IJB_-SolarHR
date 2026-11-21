/*
 * The module's clock. Services take `now` explicitly where a caller has one; this is the default
 * source for callers that do not (approval handlers, jobs started without a time) and the one a test
 * harness may replace with a fixed time. It is separate from attendance's clock on purpose: two
 * packages' browser tests can fix their own server time without moving each other's.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures). Pass null to restore the real clock. */
export function setLeaveClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
