/**
 * Pay-period slots of the tax year with this employer: earlier periods (stored records, or months
 * inferred from the joining date), this period, and the projected remaining periods. Calendar
 * arithmetic only; no statutory value.
 */
import { daysInMonth, parseDate, type BusinessDate } from '@solarhr/rules';
import type { TaxMonthRecord } from './inputs';

/** 'YYYY-MM' of a date. */
export const monthOf = (d: string): string => d.slice(0, 7);

export function addMonths(ym: string, k: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) + k;
  const year = (total - (total % 12)) / 12;
  return `${String(year).padStart(4, '0')}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Months from `a` to `b` ('YYYY-MM' or dates): b − a. */
export function monthsBetween(a: string, b: string): number {
  const pa = parseDate(`${monthOf(a)}-01`);
  const pb = parseDate(`${monthOf(b)}-01`);
  return pb.year * 12 + pb.month - (pa.year * 12 + pa.month);
}

const firstDay = (ym: string): BusinessDate => `${ym}-01`;
function lastDay(ym: string): BusinessDate {
  const p = parseDate(firstDay(ym));
  return `${ym}-${String(daysInMonth(p.year, p.month)).padStart(2, '0')}`;
}

/** The month overlaps the date range [from, to] (to open = no end). */
export function monthOverlaps(ym: string, from: string, to?: string): boolean {
  return from <= lastDay(ym) && (to === undefined || to >= firstDay(ym));
}

export type SlotSource = 'history' | 'inferred' | 'current' | 'projected';

export interface Slot {
  readonly month: string;
  readonly source: SlotSource;
  readonly hra: bigint;
  readonly basic: bigint;
  /** A stored record of a month the person's pay group locked without paying them. */
  readonly nil?: true;
}

export interface SlotInput {
  readonly taxYearStart: string;
  readonly periodFrom: string;
  readonly joiningDate: string | undefined;
  readonly records: readonly TaxMonthRecord[] | undefined;
  readonly current: { readonly hra: bigint; readonly basic: bigint };
  readonly projected: { readonly hra: bigint; readonly basic: bigint };
  readonly remaining: number;
  /**
   * WP-39: a payment after exit: the last month of employment ('YYYY-MM'). Months after it are no
   * months with this employer (none is inferred), and the payment's own month is no slot.
   */
  readonly afterExitLastMonth?: string;
}

/**
 * Slots in order. Every month of the year with this employer before this period is a slot: a
 * stored record where there is one, else `inferred` (no record: HRA and salary unknown, carried as
 * zero). Inferred months count for the months of the car perquisite and the children allowances,
 * as recorded months do, so the first run and later runs count the same months; they carry no
 * rent into the HRA test (no HRA or salary is known for them), and the caller blocks when rent is
 * declared for such a month.
 */
export function slots(input: SlotInput): Slot[] {
  const out: Slot[] = [];
  const thisMonth = monthOf(input.periodFrom);
  // Records by month (kept as given, two for one month included).
  const recorded = new Map<string, Slot[]>();
  for (const r of input.records ?? []) {
    const month = monthOf(r.periodFrom);
    const list = recorded.get(month) ?? [];
    list.push({
      month,
      source: 'history',
      hra: r.hraReceived,
      basic: r.basicSalary,
      ...(r.nilPay === true ? { nil: true as const } : {}),
    });
    recorded.set(month, list);
  }
  const start = monthOf(input.taxYearStart);
  const joined = input.joiningDate ? monthOf(input.joiningDate) : start;
  let m = joined > start ? joined : start;
  const last = input.afterExitLastMonth;
  while (m < thisMonth && (last === undefined || m <= last)) {
    out.push(...(recorded.get(m) ?? [{ month: m, source: 'inferred', hra: 0n, basic: 0n }]));
    recorded.delete(m);
    m = addMonths(m, 1);
  }
  // Records outside those months (before joining or the year, or after the exit) are kept as given.
  for (const list of recorded.values()) out.push(...list);
  out.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  if (input.afterExitLastMonth !== undefined) return out;
  out.push({ month: thisMonth, source: 'current', ...input.current });
  for (let k = 1; k <= input.remaining; k++)
    out.push({ month: addMonths(thisMonth, k), source: 'projected', ...input.projected });
  return out;
}
