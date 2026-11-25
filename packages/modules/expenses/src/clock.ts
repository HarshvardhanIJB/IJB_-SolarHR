/*
 * The module's clock. Services take `now` explicitly where a caller has one; this is the default
 * source for callers that do not (approval handlers, jobs started without a time) and the one a test
 * harness may replace with a fixed time. Separate from other packages' clocks on purpose.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures). Pass null to restore the real clock. */
export function setExpensesClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
