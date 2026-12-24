import { addDays, daysBetween, daysInMonth, maxDate, minDate, monthEnd, monthStart } from './dates';
import type { Cycle, CycleUnit } from './types';

/*
 * When a scheme's cycles run. The cycle length is a rule: a version says weekly, bi-weekly or monthly
 * (with the date a weekly or bi-weekly count starts from). A cycle never spans two versions of the
 * scheme: it ends the day before the next version takes effect, and the next one starts that day. A
 * cycle cut short is a part-cycle, and the version's own rule says how it is treated.
 */

export interface CycleRule {
  effectiveFrom: string;
  /** Inclusive; null while open-ended. */
  effectiveTo: string | null;
  unit: CycleUnit;
  anchor: string;
}

const LENGTH: Record<'weekly' | 'biweekly', number> = { weekly: 7, biweekly: 14 };

const floorDiv = (a: number, b: number): number => Math.floor(a / b);

function ruleOn(date: string, rules: readonly CycleRule[]): CycleRule | null {
  return (
    [...rules]
      .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))
      .find((r) => r.effectiveFrom <= date && (r.effectiveTo === null || date <= r.effectiveTo)) ??
    null
  );
}

/** The cycle a date falls in, or null when no version of the scheme is in force on it. */
export function cycleContaining(date: string, rules: readonly CycleRule[]): Cycle | null {
  const rule = ruleOn(date, rules);
  if (!rule) return null;
  let start: string;
  let end: string;
  let natural: number;
  if (rule.unit === 'monthly') {
    start = monthStart(date);
    end = monthEnd(date);
    natural = daysInMonth(date);
  } else {
    const length = LENGTH[rule.unit];
    start = addDays(rule.anchor, floorDiv(daysBetween(rule.anchor, date), length) * length);
    end = addDays(start, length - 1);
    natural = length;
  }
  const next = [...rules]
    .filter((r) => r.effectiveFrom > rule.effectiveFrom)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))[0];
  let to = end;
  if (rule.effectiveTo !== null) to = minDate(to, rule.effectiveTo);
  if (next) to = minDate(to, addDays(next.effectiveFrom, -1));
  const from = maxDate(start, rule.effectiveFrom);
  return { from, to, days: daysBetween(from, to) + 1, naturalDays: natural };
}

/** The cycle that follows `cycle`, or null when the scheme has no version in force the next day. */
export function cycleAfter(cycle: Cycle, rules: readonly CycleRule[]): Cycle | null {
  return cycleContaining(addDays(cycle.to, 1), rules);
}
