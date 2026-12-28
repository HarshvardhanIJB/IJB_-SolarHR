import { businessDate } from '@solarhr/core';
import type { Directory } from './compute';
import { addDays, dayWindow } from './engine';

/*
 * The day an instant belongs to, from a directory already loaded: the same rule as `owningDay`
 * (person.ts), for many instants without reading the directory again for each. The database test
 * holds the two to the same answers.
 */

export function owningDayIn(
  directory: Directory,
  timeZone: string,
  personId: string,
  at: Date,
): { date: string; seated: boolean } {
  const today = businessDate(timeZone, at);
  const ms = at.getTime();
  let seatedToday = false;
  for (const date of [today, addDays(today, -1)]) {
    const seat = directory.seatOf(personId, date);
    if (date === today) seatedToday = seat !== null;
    if (!seat) continue;
    const window = dayWindow({
      date,
      timeZone,
      shift: directory.rosterOf(personId, seat, date).shift,
      previousShift: directory.rosterOf(personId, seat, addDays(date, -1)).shift,
      nextShift: directory.rosterOf(personId, seat, addDays(date, 1)).shift,
    });
    if (ms >= Date.parse(window.from) && ms < Date.parse(window.to)) return { date, seated: true };
  }
  return { date: today, seated: seatedToday };
}
