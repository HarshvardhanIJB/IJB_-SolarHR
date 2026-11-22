import { and, eq, inArray, isNull, or, gte, lte } from '@solarhr/db/orm';
import { employments, people, type Executor } from '@solarhr/db';
import { managerOf, positionsAsOf, reportsOf } from '@solarhr/module-org';
import type { ScopedSession } from '@solarhr/core';

/*
 * Small reads of people and seats that several services need. They run on a session that may read
 * the seat (the system session after the caller's own access was checked) and return names, titles
 * and work email only: never a phone number, an address or an identifier.
 */

export interface PersonCard {
  personId: string;
  userId: string | null;
  name: string;
  workEmail: string | null;
  positionTitle: string | null;
  positionId: string | null;
}

export async function personUserId(
  ex: Executor,
  orgId: string,
  personId: string,
): Promise<string | null> {
  const [row] = await ex
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, orgId), eq(people.id, personId)));
  return row?.userId ?? null;
}

export async function personOfUser(
  ex: Executor,
  orgId: string,
  userId: string,
): Promise<string | null> {
  const [row] = await ex
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, orgId), eq(people.userId, userId)));
  return row?.id ?? null;
}

export async function personNames(
  ex: Executor,
  orgId: string,
  personIds: readonly string[],
): Promise<Map<string, { name: string; userId: string | null; workEmail: string | null }>> {
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return new Map();
  const rows = await ex
    .select({
      id: people.id,
      name: people.fullName,
      userId: people.userId,
      workEmail: people.workEmail,
    })
    .from(people)
    .where(and(eq(people.orgId, orgId), inArray(people.id, ids)));
  return new Map(
    rows.map((r) => [r.id, { name: r.name, userId: r.userId, workEmail: r.workEmail }]),
  );
}

/** The reporting manager of a seat on a date (a vacant manager's seat is passed over), or null. */
export async function managerForSeat(
  t: ScopedSession,
  positionId: string,
  asOf: string,
): Promise<PersonCard | null> {
  const { manager } = await managerOf(t, positionId, asOf);
  if (!manager?.holder) return null;
  const userId = await personUserId(t.tx, t.actor.orgId, manager.holder.personId);
  return {
    personId: manager.holder.personId,
    userId,
    name: manager.holder.fullName,
    workEmail: manager.holder.workEmail,
    positionTitle: manager.title,
    positionId: manager.positionId,
  };
}

/** The seat a person holds on a date: its position id, or null. */
export async function seatOfPerson(
  ex: Executor,
  orgId: string,
  personId: string,
  asOf: string,
): Promise<string | null> {
  const [row] = await ex
    .select({ positionId: employments.positionId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, orgId),
        eq(employments.personId, personId),
        lte(employments.startDate, asOf),
        or(isNull(employments.endDate), gte(employments.endDate, asOf)),
      ),
    );
  return row?.positionId ?? null;
}

/**
 * People who hold a seat today and have a login and who can be a buddy: colleagues of the department
 * and the other people in the team of the joiner's manager.
 */
export async function colleaguesWithLogin(
  t: ScopedSession,
  departmentId: string,
  asOf: string,
  excludePersonIds: readonly string[],
  managerPositionId: string | null = null,
): Promise<PersonCard[]> {
  const seats = await positionsAsOf(t, { asOf, filter: { departmentIds: [departmentId] } });
  const team = managerPositionId
    ? await reportsOf(t, managerPositionId, { asOf }).catch(() => [])
    : [];
  const byId = new Map([...seats, ...team].map((seat) => [seat.positionId, seat]));
  const holders = [...byId.values()].filter(
    (seat) => seat.holder && !excludePersonIds.includes(seat.holder.personId),
  );
  const names = await personNames(
    t.tx,
    t.actor.orgId,
    holders.map((seat) => seat.holder!.personId),
  );
  return holders
    .map((seat) => {
      const person = names.get(seat.holder!.personId);
      return {
        personId: seat.holder!.personId,
        userId: person?.userId ?? null,
        name: seat.holder!.fullName,
        workEmail: seat.holder!.workEmail,
        positionTitle: seat.title,
        positionId: seat.positionId,
      };
    })
    .filter((c) => c.userId)
    .sort((a, b) => a.name.localeCompare(b.name));
}
