/*
 * The module's clock. Services take `now` explicitly where it matters; this is the default source
 * for callers that do not (and the one a test harness may replace with a fixed time).
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures). Pass null to restore the real clock. */
export function setClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
