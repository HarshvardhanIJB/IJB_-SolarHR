import { and, eq, gte, lte } from '@solarhr/db/orm';
import { leaveRequests } from '@solarhr/db';
import {
  dailyRecords,
  loadDirectory,
  isWeeklyOff,
  orgTimeZone,
  type HolidayEntry,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import type { ScopedSession } from '@solarhr/core';
import { holidaysAt } from './holidays';
import { addDays } from './pure';

/*
 * A person's working calendar over a range: their seat on each date, weekly offs from the roster,
 * holidays from the published calendars at the place of work, and when the shift starts.
 */

export type Directory = Awaited<ReturnType<typeof loadDirectory>>;

export interface PersonCalendar {
  directory: Directory;
  timeZone: string;
  isWeeklyOff: (date: string) => boolean;
  holidayOn: (date: string) => string | null;
  /** A weekly off or a holiday. */
  isOff: (date: string) => boolean;
  /** The instant the shift starts (the start of the day when the person has no shift). */
  shiftStart: (date: string) => Date;
}

export async function personCalendar(
  t: ScopedSession,
  personId: string,
  from: string,
  to: string,
  /**
   * The dates a request covers: the holidays of every place of work inside them apply to all of
   * them, as a request's count always has. Outside them each date takes its own place's holidays.
   */
  core: { from: string; to: string } = { from, to: from },
): Promise<PersonCalendar> {
  const directory = await loadDirectory(t, [personId], from, to);
  const timeZone = await orgTimeZone(t);
  const keyOn = (date: string): string | null => {
    const at = directory.seatOf(personId, date);
    return at ? `${at.legalEntityId}|${at.locationId}|${at.stateCode}` : null;
  };
  const places = new Map<
    string,
    { legalEntityId: string | null; locationId: string | null; stateCode: string | null }
  >();
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const at = directory.seatOf(personId, date);
    if (!at) continue;
    places.set(keyOn(date)!, {
      legalEntityId: at.legalEntityId,
      locationId: at.locationId,
      stateCode: at.stateCode,
    });
  }
  const byPlace = new Map<string, Map<string, string>>();
  for (const [key, place] of places) {
    const found: readonly HolidayEntry[] = await holidaysAt(t, { from, to, ...place });
    byPlace.set(key, new Map(found.map((h) => [h.date, h.label])));
  }
  const merged = new Map<string, string>();
  const inCore = new Set<string>();
  for (let date = core.from; date <= core.to; date = addDays(date, 1)) {
    const key = keyOn(date);
    if (key) inCore.add(key);
  }
  for (const key of inCore) {
    for (const [date, label] of byPlace.get(key) ?? []) {
      if (date >= core.from && date <= core.to) merged.set(date, label);
    }
  }
  const holidayOn = (date: string): string | null => {
    if (date >= core.from && date <= core.to) return merged.get(date) ?? null;
    const key = keyOn(date);
    return key ? (byPlace.get(key)?.get(date) ?? null) : null;
  };
  const rosterOn = (date: string) => {
    const at = directory.seatOf(personId, date);
    return at ? directory.rosterOf(personId, at, date) : null;
  };
  const weeklyOff = (date: string): boolean => {
    const offDays = rosterOn(date)?.offDays;
    return offDays ? isWeeklyOff(date, offDays) : false;
  };
  return {
    directory,
    timeZone,
    isWeeklyOff: weeklyOff,
    holidayOn,
    isOff: (date) => weeklyOff(date) || holidayOn(date) !== null,
    shiftStart: (date) =>
      new Date(zonedMs(date, (rosterOn(date)?.shift?.start ?? '00:00').slice(0, 5), timeZone)),
  };
}

/**
 * The working days of a range with no day record: nothing says whether the person came, so such a
 * day is neither absent nor attended. Weekly offs and holidays come from the calendar, never from
 * rows, and a day of approved leave is known. Ask only for days that have passed. Callers pass a
 * trusted or suitably delegated session, having checked their own right to ask.
 */
export async function unrecordedDays(
  t: ScopedSession,
  personId: string,
  from: string,
  to: string,
): Promise<string[]> {
  // A year back at most: the store reads no more at once.
  const start = from < addDays(to, -365) ? addDays(to, -365) : from;
  if (to < start) return [];
  const records = await dailyRecords(t, { personIds: [personId], from: start, to });
  const recorded = new Set(records.map((r) => r.workDate));
  const missing: string[] = [];
  for (let date = start; date <= to; date = addDays(date, 1))
    if (!recorded.has(date)) missing.push(date);
  if (missing.length === 0) return [];
  const calendar = await personCalendar(t, personId, start, to);
  const leave = await t.tx
    .select({ from: leaveRequests.fromDate, to: leaveRequests.toDate })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, personId),
        eq(leaveRequests.status, 'approved'),
        gte(leaveRequests.toDate, start),
        lte(leaveRequests.fromDate, to),
      ),
    );
  return missing.filter(
    (date) => !calendar.isOff(date) && !leave.some((l) => l.from <= date && l.to >= date),
  );
}
