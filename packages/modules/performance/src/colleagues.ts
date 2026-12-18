import { and, asc, eq, ilike, isNotNull, ne } from '@solarhr/db/orm';
import { departments, people } from '@solarhr/db';
import { AccessDeniedError, NotFoundError, hasPermission, type ScopedSession } from '@solarhr/core';
import { orgToday, ownPersonOrNull, seatBook } from './context';
import { performancePermissions as p } from './permissions';

/*
 * A name search for the pickers of this module (a peer to nominate, someone to give feedback to, a
 * manager to name). It answers with a name, a title and a department only (no contact details, no
 * identifiers) and only for people who have a login to answer with. Names of colleagues are not a
 * secret in a company; what a person may read about them is decided elsewhere.
 */

export interface Colleague {
  personId: string;
  name: string;
  title: string | null;
  departmentId: string | null;
}

const escapeLike = (q: string) => q.replace(/[\\%_]/g, (c) => `\\${c}`);

function requireAny(s: ScopedSession): void {
  if (
    !hasPermission(s.actor, p['performance.review.own']) &&
    !hasPermission(s.actor, p['performance.feedback.give']) &&
    !hasPermission(s.actor, p['performance.cycle.manage']) &&
    !hasPermission(s.actor, p['performance.goal.read'])
  )
    throw new AccessDeniedError();
}

export interface ColleagueCard extends Colleague {
  departmentName: string | null;
  /** The person is the viewer. */
  isSelf: boolean;
}

/** One person's name, title and department (for the header of their performance record). */
export async function getColleague(s: ScopedSession, personId: string): Promise<ColleagueCard> {
  requireAny(s);
  const [row] = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId), eq(people.active, true)));
  if (!row) throw new NotFoundError('errors.performance.personNotFound');
  const book = await seatBook(s, await orgToday(s));
  const seat = book.byPerson.get(row.id);
  const [dept] = seat
    ? await s.tx
        .select({ name: departments.name })
        .from(departments)
        .where(eq(departments.id, seat.departmentId))
    : [];
  return {
    personId: row.id,
    name: row.name,
    title: seat ? (book.index.get(seat.positionId)?.title ?? null) : null,
    departmentId: seat?.departmentId ?? null,
    departmentName: dept?.name ?? null,
    isSelf: (await ownPersonOrNull(s))?.personId === row.id,
  };
}

export async function searchColleagues(
  s: ScopedSession,
  query: string,
  limit = 12,
): Promise<Colleague[]> {
  requireAny(s);
  const q = query.trim();
  if (q.length < 2) return [];
  const own = await ownPersonOrNull(s);
  const rows = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.active, true),
        isNotNull(people.userId),
        ilike(people.fullName, `%${escapeLike(q)}%`),
        own ? ne(people.id, own.personId) : undefined,
      ),
    )
    .orderBy(asc(people.fullName))
    .limit(Math.min(Math.max(limit, 1), 25));
  if (rows.length === 0) return [];
  const book = await seatBook(s, await orgToday(s));
  return rows.map((r) => {
    const seat = book.byPerson.get(r.id);
    const title = seat ? (book.index.get(seat.positionId)?.title ?? null) : null;
    return { personId: r.id, name: r.name, title, departmentId: seat?.departmentId ?? null };
  });
}
