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
 * Slots in order. Without stored records, the earlier months of the year with this employer are
 * inferred from the joining date with zero HRA and salary (`inferred`), which can only lower the
 * HRA exemption (the caller reports it).
 */
export function slots(input: SlotInput): Slot[] {
  const out: Slot[] = [];
  const thisMonth = monthOf(input.periodFrom);
  if (input.records) {
    for (const r of [...input.records].sort((a, b) => (a.periodFrom < b.periodFrom ? -1 : 1)))
      out.push({
        month: monthOf(r.periodFrom),
        source: 'history',
        hra: r.hraReceived,
        basic: r.basicSalary,
      });
  } else {
    const start = monthOf(input.taxYearStart);
    const joined = input.joiningDate ? monthOf(input.joiningDate) : start;
    let m = joined > start ? joined : start;
    const last = input.afterExitLastMonth;
    while (m < thisMonth && (last === undefined || m <= last)) {
      out.push({ month: m, source: 'inferred', hra: 0n, basic: 0n });
      m = addMonths(m, 1);
    }
  }
  if (input.afterExitLastMonth !== undefined) return out;
  out.push({ month: thisMonth, source: 'current', ...input.current });
  for (let k = 1; k <= input.remaining; k++)
    out.push({ month: addMonths(thisMonth, k), source: 'projected', ...input.projected });
  return out;
}
