import { and, eq } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { NotFoundError, hasPermission, type ScopedSession } from '@solarhr/core';
import { addDays, dayWindow } from './engine';
import { loadDirectory, orgTimeZone, type ResolvedRoster } from './compute';
import { businessDate } from '@solarhr/core';

/** The person linked to the signed-in login. Attendance acts on this person only. */
export async function ownPerson(s: ScopedSession): Promise<{ personId: string; fullName: string }> {
  if (!s.actor.userId) throw new NotFoundError('errors.attendance.noPerson');
  const [row] = await s.tx
    .select({ id: people.id, fullName: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.userId, s.actor.userId),
        eq(people.active, true),
      ),
    );
  if (!row) throw new NotFoundError('errors.attendance.noPerson');
  return { personId: row.id, fullName: row.fullName };
}

export const can = (s: ScopedSession, permission: string): boolean =>
  hasPermission(s.actor, permission);

export interface OwningDay {
  date: string;
  timeZone: string;
  window: { from: string; to: string };
  roster: ResolvedRoster;
  seat: NonNullable<ReturnType<Awaited<ReturnType<typeof loadDirectory>>['seatOf']>> | null;
}

/**
 * The day an instant belongs to for a person: the date whose window contains it (a shift that
 * crosses midnight keeps the hours after midnight). Falls back to the calendar date.
 */
export async function owningDay(s: ScopedSession, personId: string, at: Date): Promise<OwningDay> {
  const timeZone = await orgTimeZone(s);
  const today = businessDate(timeZone, at);
  const yesterday = addDays(today, -1);
  const directory = await loadDirectory(s, [personId], addDays(yesterday, -1), addDays(today, 1));
  const ms = at.getTime();
  let fallback: OwningDay | null = null;
  for (const date of [today, yesterday]) {
    const seat = directory.seatOf(personId, date);
    const roster = seat
      ? directory.rosterOf(personId, seat, date)
      : { assignmentId: null, source: null, shift: null, offDays: null };
    const before = seat ? directory.rosterOf(personId, seat, addDays(date, -1)).shift : null;
    const after = seat ? directory.rosterOf(personId, seat, addDays(date, 1)).shift : null;
    const window = dayWindow({
      date,
      timeZone,
      shift: roster.shift,
      previousShift: before,
      nextShift: after,
    });
    const day: OwningDay = { date, timeZone, window, roster, seat };
    if (date === today) fallback = day;
    if (seat && ms >= Date.parse(window.from) && ms < Date.parse(window.to)) return day;
  }
  return fallback!;
}

/** The roster, shift and window of a person's day, for reading punches that belong to it. */
export async function dayContext(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<OwningDay> {
  const timeZone = await orgTimeZone(s);
  const directory = await loadDirectory(s, [personId], addDays(date, -1), addDays(date, 1));
  const seat = directory.seatOf(personId, date);
  const roster = seat
    ? directory.rosterOf(personId, seat, date)
    : { assignmentId: null, source: null, shift: null, offDays: null };
  const before = seat ? directory.rosterOf(personId, seat, addDays(date, -1)).shift : null;
  const after = seat ? directory.rosterOf(personId, seat, addDays(date, 1)).shift : null;
  const window = dayWindow({
    date,
    timeZone,
    shift: roster.shift,
    previousShift: before,
    nextShift: after,
  });
  return { date, timeZone, window, roster, seat };
}
