import { and, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { people, roleAssignments, roles, users } from '@solarhr/db';
import { businessDate, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { orgTimeZone } from './compute';

/*
 * Who can be asked to confirm device reads. The workflow asks an HR administrator, with the
 * organisation's administrators behind them; this only reads who holds those roles, so that their
 * own days can be asked about apart from everyone else's, and so that an import can say when nobody
 * holds the role at all. The approval engine still decides who is assigned.
 */

const HR_ADMINISTRATOR = 'hr_admin';
const CONFIRMER_ROLES = [HR_ADMINISTRATOR, 'admin'];

async function holders(s: ScopedSession, roleKeys: string[]) {
  const today = businessDate(await orgTimeZone(s), clockNow());
  return and(
    eq(users.orgId, s.actor.orgId),
    eq(users.status, 'active'),
    eq(users.userType, 'staff'),
    inArray(roles.key, roleKeys),
    lte(roleAssignments.effectiveFrom, today),
    or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
  );
}

/** Among these people, those whose login could be asked to confirm, by person id. */
export async function confirmers(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, { userId: string; name: string }>> {
  if (personIds.length === 0) return new Map();
  const rows = await s.tx
    .select({ personId: people.id, userId: users.id, name: people.fullName })
    .from(people)
    .innerJoin(users, eq(users.id, people.userId))
    .innerJoin(roleAssignments, eq(roleAssignments.userId, users.id))
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .where(and(inArray(people.id, [...new Set(personIds)]), await holders(s, CONFIRMER_ROLES)));
  return new Map(rows.map((r) => [r.personId, { userId: r.userId, name: r.name }]));
}

export async function hasHrAdministrator(s: ScopedSession): Promise<boolean> {
  const rows = await s.tx
    .select({ id: users.id })
    .from(users)
    .innerJoin(roleAssignments, eq(roleAssignments.userId, users.id))
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .where(await holders(s, [HR_ADMINISTRATOR]))
    .limit(1);
  return rows.length > 0;
}
