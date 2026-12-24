import { and, eq, inArray, sql, isNull } from '@solarhr/db/orm';
import { employmentDetails, employments, people, personDetails } from '@solarhr/db';
import {
  NotFoundError,
  ScopedSession,
  businessDate,
  getFieldCipher,
  systemActor,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { orgTimeZone } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';

/** The system session on the caller's transaction, for derived writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/** The person linked to the signed-in login. Leave is applied for by this person only. */
export async function ownPerson(s: ScopedSession): Promise<{ personId: string; fullName: string }> {
  if (!s.actor.userId) throw new NotFoundError('errors.leave.noPerson');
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
  if (!row) throw new NotFoundError('errors.leave.noPerson');
  return { personId: row.id, fullName: row.fullName };
}

/** The people (of `ids`) the caller may see under `permission` (their own, their team's, or wider). */
export async function visiblePeopleIds(
  s: ScopedSession,
  ids: readonly string[],
  permission: string,
): Promise<string[]> {
  if (ids.length === 0) return [];
  const condition = await personCondition(s, permission);
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, inArray(people.id, [...ids])));
  return rows.map((r) => r.id);
}

export async function requireVisiblePerson(
  s: ScopedSession,
  personId: string,
  permission: string,
): Promise<void> {
  const [visible] = await visiblePeopleIds(s, [personId], permission);
  if (!visible) throw new NotFoundError();
}

/** The organisation's date now (never the browser's, never UTC). */
export async function orgToday(s: ScopedSession, at?: Date): Promise<string> {
  return businessDate(await orgTimeZone(s), at ?? clockNow());
}

export interface PersonFacts {
  personId: string;
  fullName: string;
  /** First day of the current employment. */
  joinDate: string | null;
  /** Last day of employment, when it has ended. */
  exitDate: string | null;
  employmentType: string | null;
  gender: string | null;
  /** The date the person was confirmed in employment, when recorded. */
  confirmationDate: string | null;
}

/** Joining date, end of employment, employment type and gender of people as of a date. */
export async function personFacts(
  s: ScopedSession,
  personIds: readonly string[],
  asOf: string,
): Promise<Map<string, PersonFacts>> {
  const out = new Map<string, PersonFacts>();
  if (personIds.length === 0) return out;
  const ids = [...personIds];
  const names = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, ids)));
  const jobs = await s.tx
    .select({
      personId: employments.personId,
      // The start of continuous service: a seat move keeps the employment and its history rows.
      start: sql<string>`coalesce((select min(h.start_date) from employments h
        where h.continued_by_employment_id = "employments"."id"), "employments"."start_date")::text`,
      end: employments.endDate,
      joined: employmentDetails.dateOfJoining,
      type: employmentDetails.employmentType,
      confirmed: employmentDetails.confirmationDate,
    })
    .from(employments)
    .leftJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        inArray(employments.personId, ids),
        isNull(employments.continuedByEmploymentId),
      ),
    )
    .orderBy(sql`${employments.startDate} desc`);
  const details = await s.tx
    .select({ personId: personDetails.personId, gender: personDetails.gender })
    .from(personDetails)
    .where(and(eq(personDetails.orgId, s.actor.orgId), inArray(personDetails.personId, ids)));
  const gender = new Map(details.map((d) => [d.personId, d.gender?.trim().toLowerCase() ?? null]));
  for (const person of names) {
    const mine = jobs.filter((j) => j.personId === person.id);
    const current =
      mine.find((j) => j.start <= asOf && (j.end === null || j.end >= asOf)) ??
      mine.find((j) => j.start <= asOf) ??
      mine[0];
    out.set(person.id, {
      personId: person.id,
      fullName: person.name,
      joinDate: current ? (current.joined ?? current.start) : null,
      exitDate: current?.end ?? null,
      employmentType: current?.type ?? null,
      gender: gender.get(person.id) ?? null,
      confirmationDate: current?.confirmed ?? null,
    });
  }
  return out;
}
