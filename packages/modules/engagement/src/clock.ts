/* The module's clock: the default for jobs and services, replaced by tests. */
let override: (() => Date) | null = null;

export function now(): Date {
  return override ? override() : new Date();
}

export function setEngagementClockOverride(fn: (() => Date) | null): void {
  override = fn;
}
