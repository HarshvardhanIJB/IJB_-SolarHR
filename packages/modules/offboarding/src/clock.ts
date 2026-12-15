/*
 * The module's clock: the default "now" for "today" when a caller passes none. A test harness may
 * fix it (the browser flow moves past a last working day this way); never set in production.
 */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

export function setOffboardingClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
