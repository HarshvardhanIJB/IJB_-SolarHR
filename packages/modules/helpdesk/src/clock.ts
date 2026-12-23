/*
 * The module's clock: the source of "now" for every service of this module, so a test can move it.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures). Pass null to restore the real clock. */
export function setHelpdeskClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
