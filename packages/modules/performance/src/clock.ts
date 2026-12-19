/*
 * The module's clock: the default source for callers that have no `now` (approval handlers, jobs)
 * and the one a test may replace with a fixed time.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures). Pass null to restore the real clock. */
export function setPerformanceClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
