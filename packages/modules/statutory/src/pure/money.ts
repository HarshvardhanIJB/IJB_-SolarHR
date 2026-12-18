/*
 * Money is whole paise in a bigint. These helpers only format and parse; no rate or limit lives here.
 */

export const sum = (values: Iterable<bigint>): bigint => {
  let total = 0n;
  for (const v of values) total += v;
  return total;
};

/** Indian digit grouping with two decimals: 12345678 paise -> "1,23,456.78". */
export function inr(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rupees = (abs / 100n).toString();
  const cents = (abs % 100n).toString().padStart(2, '0');
  let grouped = rupees;
  if (rupees.length > 3) {
    const head = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    grouped = `${head},${rupees.slice(-3)}`;
  }
  return `${negative ? '-' : ''}${grouped}.${cents}`;
}

/** Reads the engine's formatted money ("₹43,766.00", "-₹14,676.50") back into paise; null when it is not money. */
export function parseMoneyText(text: string): bigint | null {
  const m = /^(-?)₹([\d,]+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const rupees = BigInt(m[2]!.replace(/,/g, ''));
  const cents = BigInt((m[3] ?? '0').padEnd(2, '0'));
  const value = rupees * 100n + cents;
  return m[1] === '-' ? -value : value;
}

export type Rounding = 'refuse' | 'nearest' | 'down' | 'up';

/** Whole rupees of an amount in paise, by the layout's rounding rule; null when the rule is "refuse" and paise are left. */
export function toRupees(paise: bigint, rounding: Rounding): bigint | null {
  const rest = paise % 100n;
  const base = paise / 100n; // truncates toward zero
  if (rest === 0n) return base;
  if (rounding === 'refuse') return null;
  const negative = paise < 0n;
  const abs = negative ? -rest : rest;
  let adjust = 0n;
  if (rounding === 'up') adjust = 1n;
  else if (rounding === 'nearest') adjust = abs >= 50n ? 1n : 0n;
  if (adjust === 0n) return base;
  return negative ? base - 1n : base + 1n;
}

/** Whole days from a decimal text ("26", "25.5") by a rounding rule; null when "refuse" and a fraction is left. */
export function toDays(text: string, rounding: Rounding): number | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return null;
  const whole = Number(m[1]);
  const fraction = m[2] ? Number(`0.${m[2]}`) : 0;
  if (fraction === 0) return whole;
  if (rounding === 'refuse') return null;
  if (rounding === 'up') return whole + 1;
  if (rounding === 'down') return whole;
  return fraction >= 0.5 ? whole + 1 : whole;
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sept',
  'Oct',
  'Nov',
  'Dec',
];
const MONTHS_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "30 Sep 2026" from an ISO date (day first everywhere). */
export function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "September 2026" from an ISO date. */
export function monthLabel(iso: string): string {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return `${MONTHS_LONG[m - 1]} ${y}`;
}

/** Date in a layout's format from an ISO date. */
export function formatDate(
  iso: string,
  format: 'DD/MM/YYYY' | 'DD-MM-YYYY' | 'YYYY-MM-DD',
): string {
  const [y, m, d] = iso.split('-') as [string, string, string];
  if (format === 'YYYY-MM-DD') return iso;
  const sep = format === 'DD/MM/YYYY' ? '/' : '-';
  return `${d}${sep}${m}${sep}${y}`;
}

/** The ISO date back from a layout's format, or null when the text does not match it. */
export function parseDate(
  text: string,
  format: 'DD/MM/YYYY' | 'DD-MM-YYYY' | 'YYYY-MM-DD',
): string | null {
  const re =
    format === 'DD/MM/YYYY'
      ? /^(\d{2})\/(\d{2})\/(\d{4})$/
      : format === 'DD-MM-YYYY'
        ? /^(\d{2})-(\d{2})-(\d{4})$/
        : /^(\d{4})-(\d{2})-(\d{2})$/;
  const m = re.exec(text);
  if (!m) return null;
  const [d, mo, y] = format === 'YYYY-MM-DD' ? [m[3]!, m[2]!, m[1]!] : [m[1]!, m[2]!, m[3]!];
  const iso = `${y}-${mo}-${d}`;
  const probe = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

/** First day and last day of the month containing an ISO date (calendar arithmetic, not an instant). */
export function monthBounds(iso: string): { from: string; to: string } {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
}

export function addMonths(iso: string, months: number): string {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
}

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}
