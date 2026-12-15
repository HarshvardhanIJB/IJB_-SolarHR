import { and, eq } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { businessDate, DomainError, type ScopedSession } from '@solarhr/core';
import { now as attendanceNow, orgTimeZone } from '@solarhr/module-attendance';

/** The person linked to the signed-in login, or null (an administrator may have none). */
export async function ownPersonOrNull(
  s: ScopedSession,
): Promise<{ personId: string; fullName: string } | null> {
  if (!s.actor.userId) return null;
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
  return row ? { personId: row.id, fullName: row.fullName } : null;
}

/**
 * Runs one part of a screen. A part the person may not see (or that has nothing to show yet) is
 * `null` and the screen leaves it out; any other failure is a real fault and is raised.
 */
export async function settle<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DomainError) return null;
    throw error;
  }
}

export interface OrgDay {
  /** The organisation's date (YYYY-MM-DD) in its own time zone. */
  today: string;
  timeZone: string;
  /** The server's instant (the attendance clock, which a browser test may fix). */
  now: Date;
}

/**
 * The instant a screen is read at: the one given, or the server's clock (the attendance clock, which
 * a browser test may fix). Every read of one screen takes this one instant, so no part of a page
 * is computed on a different day from the rest.
 */
export const pageNow = (at?: Date): Date => at ?? attendanceNow();

export async function orgDay(s: ScopedSession, at?: Date): Promise<OrgDay> {
  const now = pageNow(at);
  const timeZone = await orgTimeZone(s);
  return { today: businessDate(timeZone, now), timeZone, now };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? name;

/** Whole days from one date to another (YYYY-MM-DD), negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000,
  );
}

/** The organisation's date of an instant. */
export function dateIn(timeZone: string, at: Date): string {
  return businessDate(timeZone, at);
}
