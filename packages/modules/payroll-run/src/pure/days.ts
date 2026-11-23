/*
 * Days as thousandths of a day (integers), the way period close and leave hold them, and as the
 * exact decimal text the payroll engine takes ("1.5"). No floats anywhere.
 */

/** 1500 → "1.5", 1000 → "1", 0 → "0". */
export function milliToText(milli: number): string {
  if (!Number.isInteger(milli) || milli < 0)
    throw new RangeError('days must be a non-negative whole number of thousandths');
  const whole = Math.floor(milli / 1000);
  const frac = milli % 1000;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

/** "1.5" → 1500. Only the engine's decimal form (up to four places) is accepted; more than three places is refused. */
export function textToMilli(text: string): number {
  const m = /^(\d{1,6})(?:\.(\d{1,4}))?$/.exec(text);
  if (!m) throw new RangeError(`"${text}" is not a number of days`);
  const frac = (m[2] ?? '').padEnd(3, '0');
  if (frac.length > 3 && frac.slice(3).replace(/0/g, '') !== '')
    throw new RangeError('days have at most three decimal places');
  return Number(m[1]) * 1000 + Number(frac.slice(0, 3));
}
