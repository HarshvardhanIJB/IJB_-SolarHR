import { addDays, dayOfMonth, diffDays } from './dates';

/*
 * Attendance periods from effective-dated cycle settings. A period starts on every date whose day
 * of the month equals the start day of the settings in force on that date; it runs to the day
 * before the next start. A start day of 26 gives 26 Jan to 25 Feb, 26 Feb to 25 Mar, and so on,
 * across month and year ends alike. When the start day changes, the period running at the change
 * simply ends where the new cycle's first start falls. The functions are pure: no clock, no
 * database. Settings values (start day, cut-off) are data; none is chosen here.
 */

export interface CycleSettings {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** 1..28 */
  startDay: number;
  cutOffDays: number;
  reminderDays: readonly number[];
}

export interface PeriodSpan {
  from: string;
  to: string;
  /** The settings in force on the first day of the period. */
  settingsId: string;
  /** The date by which every level should have signed off. */
  cutOffDate: string;
}

/** Longest search for a start in either direction (a period is at most about two months). */
const SEARCH_DAYS = 120;

export function settingsFor(
  settings: readonly CycleSettings[],
  date: string,
): CycleSettings | null {
  return (
    settings.find(
      (s) => s.effectiveFrom <= date && (s.effectiveTo === null || s.effectiveTo >= date),
    ) ?? null
  );
}

const isStart = (settings: readonly CycleSettings[], date: string): CycleSettings | null => {
  const s = settingsFor(settings, date);
  return s && dayOfMonth(date) === s.startDay ? s : null;
};

/** The first date at or after the earliest settings on which a period starts. */
export function firstStart(settings: readonly CycleSettings[]): string | null {
  if (settings.length === 0) return null;
  const earliest = settings.reduce((a, b) => (a.effectiveFrom <= b.effectiveFrom ? a : b));
  for (let i = 0; i < SEARCH_DAYS; i += 1) {
    const d = addDays(earliest.effectiveFrom, i);
    if (isStart(settings, d)) return d;
  }
  return null;
}

/** The next start strictly after `date`, or null when the settings do not reach one. */
function nextStartAfter(settings: readonly CycleSettings[], date: string): string | null {
  for (let i = 1; i <= SEARCH_DAYS; i += 1) {
    const d = addDays(date, i);
    if (isStart(settings, d)) return d;
  }
  return null;
}

function spanFrom(settings: readonly CycleSettings[], start: string): PeriodSpan | null {
  const s = isStart(settings, start);
  if (!s) return null;
  const next = nextStartAfter(settings, start);
  if (!next) return null;
  const to = addDays(next, -1);
  return { from: start, to, settingsId: s.id, cutOffDate: addDays(to, s.cutOffDays) };
}

/** The period that contains `date`, or null when no settings cover it. */
export function periodContaining(
  settings: readonly CycleSettings[],
  date: string,
): PeriodSpan | null {
  const first = firstStart(settings);
  if (!first || date < first) return null;
  for (let i = 0; i <= SEARCH_DAYS; i += 1) {
    const d = addDays(date, -i);
    if (d < first) return null;
    if (isStart(settings, d)) {
      const span = spanFrom(settings, d);
      return span && span.to >= date ? span : null;
    }
  }
  return null;
}

/** Every period that overlaps `from`..`to`, in order. */
export function generatePeriods(
  settings: readonly CycleSettings[],
  range: { from: string; to: string },
): PeriodSpan[] {
  if (range.to < range.from) return [];
  const out: PeriodSpan[] = [];
  let cursor: PeriodSpan | null = periodContaining(settings, range.from);
  if (!cursor) {
    const first = firstStart(settings);
    if (!first || first > range.to) return [];
    cursor = spanFrom(settings, first);
  }
  while (cursor && cursor.from <= range.to) {
    out.push(cursor);
    cursor = spanFrom(settings, addDays(cursor.to, 1));
  }
  return out;
}

/** Days in a period, both ends included. */
export const periodLength = (period: { from: string; to: string }): number =>
  diffDays(period.from, period.to) + 1;

/** A short plain label such as "26 Oct to 25 Nov 2026" (month names are English; screens localise their own). */
export function periodKey(period: { from: string; to: string }): string {
  return `${period.from}..${period.to}`;
}
