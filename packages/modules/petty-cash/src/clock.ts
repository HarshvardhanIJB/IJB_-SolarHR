/*
 * The module's clock. A test or the demo story may replace it; separate from other packages' clocks.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

/** Replaces the clock. Pass null to restore the real clock. */
export function setPettyCashClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
