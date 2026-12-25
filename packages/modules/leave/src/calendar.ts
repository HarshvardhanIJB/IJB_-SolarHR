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
