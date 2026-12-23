import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { backupSettings, rolePermissions, roles, type Database } from '@solarhr/db';
import { ROLE_GRANTS } from './permissions';

/*
 * The backup module's permissions and starting retention. Permissions, workflows and templates live
 * here, apart from any invented demo data: the reference-data seed calls this for a real site too.
 * Idempotent. There is no demo data: backups are off in demo mode.
 */

export const backupSeedId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr:backup:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedBackup(db: Database, orgId: string): Promise<{ permissions: number }> {
  let permissions = 0;
  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const permission of list) {
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: backupSeedId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: null,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      permissions += inserted.length;
    }
  }
  await db
    .insert(backupSettings)
    .values({ id: backupSeedId('settings'), orgId })
    .onConflictDoNothing();
  return { permissions };
}
