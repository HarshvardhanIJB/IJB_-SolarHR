import { roleAssignments, rolePermissions, roles, users, type Executor } from '@solarhr/db';
import { and, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import { permissionMatches } from '@solarhr/core';

/*
 * Who holds what today, for sharing (whom a report can be shared with, which roles are mine) and
 * for telling an administrator when a schedule's owner is gone.
 */

const holding = (orgId: string, today: string) =>
  and(
    eq(roleAssignments.orgId, orgId),
    lte(roleAssignments.effectiveFrom, today),
    or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
  );

/** The ids of the roles a user holds today. */
export async function roleIdsOf(
  ex: Executor,
  orgId: string,
  userId: string,
  today: string,
): Promise<string[]> {
  const rows = await ex
    .selectDistinct({ id: roleAssignments.roleId })
    .from(roleAssignments)
    .where(and(holding(orgId, today), eq(roleAssignments.userId, userId)));
  return rows.map((r) => r.id);
}

/** Active staff whose role grants `permission` at any scope, by name. */
export async function staffHolding(
  ex: Executor,
  orgId: string,
  permission: string,
  today: string,
): Promise<{ id: string; name: string; roleId: string }[]> {
  const rows = await ex
    .selectDistinct({
      id: users.id,
      name: users.name,
      roleId: roles.id,
      permission: rolePermissions.permission,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        holding(orgId, today),
        eq(users.orgId, orgId),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
      ),
    );
  return rows.filter((r) => permissionMatches(r.permission, permission));
}
