/** One line of the explanation of an amount: a code the screens translate, its parameters and the rule versions read. */
export interface ExplanationStep {
  code: string;
  params: Record<string, string | number | boolean | null>;
  versionIds: string[];
}

export const PORTIONS = ['full', 'first_half', 'second_half'] as const;
export type Portion = (typeof PORTIONS)[number];

/** One day is 1000. Half days and fractional accruals are whole thousandths, never floats. */
export const MILLI_PER_DAY = 1000;
export const MILLI_PER_HALF = 500;

export const portionMilli = (portion: Portion): number =>
  portion === 'full' ? MILLI_PER_DAY : MILLI_PER_HALF;

/** `2.5`, `1`, `0.25`: thousandths of a day as the number of days, without trailing zeros. */
export function formatDays(milli: number): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const whole = Math.trunc(abs / 1000);
  const frac = String(abs % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${sign}${whole}${frac ? `.${frac}` : ''}`;
}

/** Parses `2`, `2.5`, `0.25` into thousandths; null when it is not a number of days with at most three decimals. */
export function parseDays(text: string): number | null {
  const m = /^(-?)(\d{1,4})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  const milli = Number(m[2]) * 1000 + Number((m[3] ?? '').padEnd(3, '0'));
  return m[1] ? -milli : milli;
}
