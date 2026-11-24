/*
 * The team's calendar for the coming weeks: leave, holidays, joiners and probation ends merged into
 * one list by day. Pure; the team service supplies the entries from the modules' reads.
 */

export const CALENDAR_KINDS = [
  'leave',
  'leave_waiting',
  'holiday',
  'joiner',
  'probation_end',
] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export interface CalendarEntry {
  id: string;
  kind: CalendarKind;
  /** First day (inclusive). */
  from: string;
  /** Last day (inclusive); equals `from` for a single day. */
  to: string;
  /** Person's name, or the holiday's name. */
  title: string;
  /** Leave type, role title: short plain words. */
  detail?: string | null | undefined;
}

export interface CalendarDay {
  date: string;
  entries: CalendarEntry[];
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The days from `from` to `to` (inclusive) that have at least one entry, each with its entries. */
export function layoutCalendar(
  entries: readonly CalendarEntry[],
  window: { from: string; to: string },
): CalendarDay[] {
  const days: CalendarDay[] = [];
  const kindOrder = new Map(CALENDAR_KINDS.map((kind, index) => [kind, index]));
  for (let date = window.from; date <= window.to; date = addDays(date, 1)) {
    const hit = entries
      .filter((entry) => entry.from <= date && entry.to >= date)
      .sort(
        (a, b) =>
          (kindOrder.get(a.kind) ?? 0) - (kindOrder.get(b.kind) ?? 0) ||
          a.title.localeCompare(b.title) ||
          a.id.localeCompare(b.id),
      );
    if (hit.length > 0) days.push({ date, entries: hit });
  }
  return days;
}
