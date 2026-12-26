import { and, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { people, roleAssignments, rolePermissions, users } from '@solarhr/db';
import { sessionToday, trustedSession, type CaseAccess } from '../context';
import { managerOf } from '@solarhr/module-org';
import { kitPartsLink, notifyQuietly, onboardingEvents } from '../notify';
import { p } from '../permissions';
import type { Party } from './model';

/*
 * Telling the other signers a form is waiting: the joiner's manager, and whoever holds the right to
 * sign the finance, safety or IT part. A notice carries the joiner's name and nothing else.
 */

const PART_PERMISSION: Partial<Record<Party, string>> = {
  finance: p['onboarding.kit.sign_finance'],
  safety: p['onboarding.kit.sign_safety'],
  it: p['onboarding.kit.sign_it'],
};

/** Holders of one of these rights today, for this case's company and department. */
async function holders(access: CaseAccess, permissions: string[]): Promise<string[]> {
  if (permissions.length === 0) return [];
  const today = await sessionToday(access.s);
  const rows = await access.s.tx
    .selectDistinct({ id: users.id })
    .from(roleAssignments)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, access.s.actor.orgId),
        eq(users.status, 'active'),
        inArray(rolePermissions.permission, permissions),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
        or(
          eq(roleAssignments.scopeType, 'all'),
          and(
            eq(roleAssignments.scopeType, 'department'),
            eq(roleAssignments.scopeRef, access.row.departmentId),
          ),
          ...(access.row.legalEntityId
            ? [
                and(
                  eq(roleAssignments.scopeType, 'entity'),
                  eq(roleAssignments.scopeRef, access.row.legalEntityId),
                ),
              ]
            : []),
        ),
      ),
    );
  return rows.map((r) => r.id);
}

async function managerUser(access: CaseAccess): Promise<string | null> {
  const t = trustedSession(access.s);
  const { manager } = await managerOf(t, access.row.positionId, await sessionToday(access.s));
  if (!manager?.holder) return null;
  const [person] = await t.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, t.actor.orgId), eq(people.id, manager.holder.personId)));
  return person?.userId ?? null;
}

const candidateName = (access: CaseAccess) =>
  String((access.row.facts as { candidateName?: string }).candidateName ?? '');

export async function notifySigners(access: CaseAccess, parties: readonly Party[]): Promise<void> {
  const permissions = parties.flatMap((party) => PART_PERMISSION[party] ?? []);
  const recipients = await holders(access, permissions);
  if (parties.includes('manager')) {
    const manager = await managerUser(access);
    if (manager) recipients.push(manager);
  }
  await notifyQuietly(
    access.s,
    onboardingEvents.kitPart,
    recipients,
    { candidateName: candidateName(access) },
    kitPartsLink(),
  );
}

export async function notifyWitness(access: CaseAccess, userId: string): Promise<void> {
  await notifyQuietly(
    access.s,
    onboardingEvents.kitPart,
    [userId],
    { candidateName: candidateName(access) },
    kitPartsLink(),
  );
}
