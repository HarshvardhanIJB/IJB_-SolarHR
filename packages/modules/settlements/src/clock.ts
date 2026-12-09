/*
 * The module's clock: the default "now" for callers that do not pass one (approval handlers, jobs);
 * a test harness may fix it. Separate from other packages' clocks on purpose.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

export function setSettlementsClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
