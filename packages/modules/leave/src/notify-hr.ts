import { and, eq, sql } from '@solarhr/db/orm';
import { roleAssignments, roles, users } from '@solarhr/db';
import { DomainError, notify, type ScopedSession } from '@solarhr/core';

/** Tells every staff login holding the HR administrator role today. A failure to tell never undoes work. */
export async function notifyHr(
  t: ScopedSession,
  input: {
    event: Parameters<typeof notify>[1]['event'];
    vars: Record<string, string>;
    path: string;
    today: string;
  },
): Promise<boolean> {
  const rows = await t.tx
    .selectDistinct({ id: users.id })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, t.actor.orgId),
        eq(roles.key, 'hr_admin'),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
        sql`${roleAssignments.effectiveFrom} <= ${input.today}`,
        sql`(${roleAssignments.effectiveTo} is null or ${roleAssignments.effectiveTo} >= ${input.today})`,
      ),
    );
  if (rows.length === 0) return false;
  try {
    await notify(t, {
      event: input.event,
      recipients: rows.map((r) => r.id),
      vars: input.vars,
      link: { path: input.path },
    });
    return true;
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    return false;
  }
}
