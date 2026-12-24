/*
 * The module's clock. Services take the time from here where a caller has none (approval handlers,
 * payroll hooks); a test harness may replace it with a fixed time. Separate from other packages'
 * clocks on purpose.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures). Pass null to restore the real clock. */
export function setBenefitsClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
