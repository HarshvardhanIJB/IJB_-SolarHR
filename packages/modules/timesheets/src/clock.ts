/*
 * The module's clock. Tests pin it; nothing else reads the machine's time directly.
 */
let override: (() => Date) | null = null;

export const now = (): Date => override?.() ?? new Date();

export function setTimesheetsClockOverride(clock: (() => Date) | null): void {
  override = clock;
}
