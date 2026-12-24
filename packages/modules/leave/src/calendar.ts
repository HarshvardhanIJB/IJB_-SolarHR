import {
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
): Promise<PersonCalendar> {
  const directory = await loadDirectory(t, [personId], from, to);
  const timeZone = await orgTimeZone(t);
  const places = new Map<
    string,
    { legalEntityId: string | null; locationId: string | null; stateCode: string | null }
  >();
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const at = directory.seatOf(personId, date);
    if (!at) continue;
    places.set(`${at.legalEntityId}|${at.locationId}|${at.stateCode}`, {
      legalEntityId: at.legalEntityId,
      locationId: at.locationId,
      stateCode: at.stateCode,
    });
  }
  const holidays = new Map<string, string>();
  for (const place of places.values()) {
    const found: readonly HolidayEntry[] = await holidaysAt(t, { from, to, ...place });
    for (const h of found) holidays.set(h.date, h.label);
  }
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
    holidayOn: (date) => holidays.get(date) ?? null,
    isOff: (date) => weeklyOff(date) || holidays.has(date),
    shiftStart: (date) =>
      new Date(zonedMs(date, (rosterOn(date)?.shift?.startTime ?? '00:00').slice(0, 5), timeZone)),
  };
}
