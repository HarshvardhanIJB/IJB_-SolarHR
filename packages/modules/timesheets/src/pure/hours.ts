/*
 * Hours are kept as whole minutes. People type "7.5", "7,5", "7:30" or "7h 30".
 */

export function parseHours(text: string): number | null {
  const value = text.trim().toLowerCase().replace(',', '.');
  if (value === '') return 0;
  const clock = /^(\d{1,2})\s*(?::|h)\s*([0-5]?\d)\s*m?$/.exec(value);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const decimal = /^(\d{1,2}(\.\d{1,2})?|\.\d{1,2})\s*h?$/.exec(value);
  if (decimal) return Math.round(Number.parseFloat(value) * 60);
  return null;
}

/** 450 → "7:30". */
export function formatHours(minutes: number): string {
  const sign = minutes < 0 ? '-' : '';
  const whole = Math.abs(Math.round(minutes));
  return `${sign}${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Decimal hours for a spreadsheet, to two places: 450 → 7.5. */
export const decimalHours = (minutes: number): number => Math.round((minutes * 100) / 60) / 100;
