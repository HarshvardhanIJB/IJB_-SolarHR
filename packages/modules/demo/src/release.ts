import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { orgs, rolePermissions, roles, type Database } from '@solarhr/db';
import { DEMO_ROLE_GRANTS } from './permissions';

/*
 * What a demo deployment needs on top of the normal demo seed (run by `release-run.ts` only when
 * DEMO_MODE is on): the suggestion permissions on the admin roles, and no second factor for staff
 * on the demo organisation (the "sign in as" panel starts a session without a password, and a
 * reviewer has no authenticator app). Both are idempotent and only touch the demo organisation.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:demo-mode:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** Gives the admin roles the suggestion permissions. Returns how many grants were added. */
export async function grantDemoPermissions(db: Database, orgId: string): Promise<number> {
  let added = 0;
  for (const [roleKey, permissions] of Object.entries(DEMO_ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of permissions) {
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      added += inserted.length;
    }
  }
  return added;
}

/** Turns off the staff second-factor requirement for the demo organisation (an organisation setting). */
export async function prepareDemoOrg(db: Database, orgId: string): Promise<void> {
  await db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, orgId));
}
