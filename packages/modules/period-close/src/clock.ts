/*
 * The module's clock. Services take `now` explicitly where it matters; this is the default source
 * for callers that do not (and the one a browser-test fixture may replace with a fixed time).
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures). Pass null to restore the real clock. */
export function setPeriodCloseClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
