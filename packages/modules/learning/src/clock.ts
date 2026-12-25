/*
 * The module's clock: the default source for jobs and services that have no `now`, and the one a
 * test replaces to move time (joiners, repeating training, expiry reminders).
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock (tests, browser-test fixtures, the demo story). Null restores the real one. */
export function setLearningClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
