/*
 * The module's clock. `orgToday` reads it, so "today" in compensation (the closed-tax-year check of
 * a revision, the date a letter carries) is a seam tests and browser-test fixtures can pin. Separate
 * from other packages' clocks on purpose.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests). Pass null to restore the real clock. */
export function setCompensationClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
