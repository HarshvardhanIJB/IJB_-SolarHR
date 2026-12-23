import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { backupSettings, rolePermissions, roles, type Database } from '@solarhr/db';
import { ROLE_GRANTS } from './permissions';

/*
 * The backup module's reference data: what a real site needs before anyone uses it, with no invented
 * person or record. Idempotent; each item is one named insert that never updates or deletes what is
 * there (the ids are stable, so a second run adds nothing). The reference-data release (core/reference)
 * will apply each item once per organisation by its key.
 */

export const backupReferenceId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr:backup:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

/** The key of one role-permission grant item, e.g. `backup.grant.admin.backup.status.read`. */
export const grantItemKey = (roleKey: string, permission: string) =>
  `backup.grant.${roleKey}.${permission}`;
/** The key of the starting retention setting item. */
export const SETTINGS_ITEM_KEY = 'backup.settings.retention';

export async function applyBackupReference(input: {
  db: Database;
  orgId: string;
}): Promise<{ permissions: number }> {
  const { db, orgId } = input;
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
          id: backupReferenceId(`role-permission:${roleKey}:${permission}`),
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
    .values({ id: backupReferenceId('settings'), orgId })
    .onConflictDoNothing();
  return { permissions };
}
