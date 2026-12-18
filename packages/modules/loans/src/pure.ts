/*
 * Pure loan arithmetic: nothing here touches a database. Money is bigint paise.
 */
export * from './constants';

export interface ScheduleLine {
  no: number;
  /** First day of the month the instalment falls due. */
  dueMonth: string;
  amountPaise: bigint;
}

/** `2026-03-01` plus `n` months, as the first day of the month. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const mm = (index % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(mm).padStart(2, '0')}-01`;
}

export const isFirstOfMonth = (value: string): boolean => /^\d{4}-(0[1-9]|1[0-2])-01$/.test(value);

/**
 * Equal instalments in paise from the start month on. Each is the principal divided by the count,
 * rounded down; the last takes the remainder, so the instalments add up to the principal exactly.
 */
export function buildSchedule(
  principalPaise: bigint,
  count: number,
  startMonth: string,
): ScheduleLine[] {
  if (principalPaise <= 0n) throw new RangeError('The principal must be positive.');
  if (!Number.isInteger(count) || count < 1) throw new RangeError('At least one instalment.');
  if (!isFirstOfMonth(startMonth)) throw new RangeError('The start month is a first of month.');
  const n = BigInt(count);
  const each = principalPaise / n;
  if (each <= 0n) throw new RangeError('Each instalment must be at least one paisa.');
  const lines: ScheduleLine[] = [];
  let sum = 0n;
  for (let i = 1; i <= count; i += 1) {
    const amountPaise = i === count ? principalPaise - sum : each;
    sum += amountPaise;
    lines.push({ no: i, dueMonth: addMonths(startMonth, i - 1), amountPaise });
  }
  return lines;
}

/** First day of the month a date falls in. */
export const monthStart = (date: string): string => `${date.slice(0, 7)}-01`;

/** The instalment's code in payroll (a payroll input item code: lowercase letters and digits). */
export const instalmentCode = (instalmentId: string): string =>
  `i${instalmentId.replace(/-/g, '')}`;

const CODE_RE = /^(recovery|carried)\.src\.loans\.i([0-9a-f]{32})$/;

/** What a locked payroll line says about a loan instalment, or null for any other line. */
export function parseLoanLine(
  code: string,
): { part: 'instalment' | 'carried'; instalmentId: string } | null {
  const m = CODE_RE.exec(code);
  if (!m) return null;
  const h = m[2]!;
  return {
    part: m[1] === 'carried' ? 'carried' : 'instalment',
    instalmentId: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`,
  };
}

/** Rupees for display: whole rupees with Indian grouping, paise only when there are some. */
export function inr(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = abs / 100n;
  const rest = abs % 100n;
  const grouped = new Intl.NumberFormat('en-IN').format(whole);
  const text = rest === 0n ? grouped : `${grouped}.${rest.toString().padStart(2, '0')}`;
  return `${negative ? '-' : ''}₹${text}`;
}

/** Paise from a rupee amount typed by a person ("12,500", "12500.50"); null when it is not money. */
export function parseRupees(text: string): bigint | null {
  const clean = text.replace(/[,\s₹]/g, '');
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!m) return null;
  const paise = BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
  return paise > 0n ? paise : null;
}

/** A status chip needs these words; the instalment still to take after a pause or a short one. */
export function describeInstalments(lines: readonly { status: string }[]): {
  recovered: number;
  short: number;
  scheduled: number;
  cancelled: number;
} {
  const out = { recovered: 0, short: 0, scheduled: 0, cancelled: 0 };
  for (const l of lines) out[l.status as keyof typeof out] += 1;
  return out;
}

/** Whole months from one first-of-month to another. */
export function monthsApart(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

export interface EndDates {
  /** The month of the last instalment as scheduled (after any pause). */
  planned: string | null;
  /**
   * The month the loan is expected to be repaid: the planned one, or later when a shortfall is
   * carried. Null when it cannot be estimated yet (further off than `MAX_ESTIMATE_MONTHS`).
   */
  expected: string | null;
}

/** Beyond this many months after the schedule an estimate says nothing worth showing. */
export const MAX_ESTIMATE_MONTHS = 24;

/**
 * When the loan should end. With nothing carried that is the last scheduled month. With a shortfall
 * carried, it takes one more month for each instalment's worth carried, counted from the later of
 * the last scheduled month and the last month payroll ran it. The scheduled instalment sets the
 * pace, never the last amount taken, which can be a paisa.
 */
export function endDates(input: {
  dueMonths: readonly string[];
  carriedPaise: bigint;
  instalmentPaise: bigint;
  /** A date in the latest month payroll asked for this loan, or null. */
  lastRunOn: string | null;
}): EndDates {
  const planned = [...input.dueMonths].sort().at(-1) ?? null;
  if (!planned || input.carriedPaise === 0n) return { planned, expected: planned };
  if (input.instalmentPaise <= 0n) return { planned, expected: null };
  const months = (input.carriedPaise + input.instalmentPaise - 1n) / input.instalmentPaise;
  if (months > BigInt(MAX_ESTIMATE_MONTHS)) return { planned, expected: null };
  const run = input.lastRunOn ? monthStart(input.lastRunOn) : planned;
  return { planned, expected: addMonths(run > planned ? run : planned, Number(months)) };
}
