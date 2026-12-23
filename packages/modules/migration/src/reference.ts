import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, rolePermissions, roles, type Database } from '@solarhr/db';
import { insertWorkflowVersion } from '@solarhr/core';
import { BATCH_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerMigrationModule } from './register';

/*
 * The migration module's reference data: its permissions and its approval route (a second person, as
 * data), with no invented person or record. Idempotent; each item is one named insert that never updates
 * or deletes what is there. The reference-data release (core/reference) will apply each item once per
 * organisation by its key: `migration.grant.<role>.<permission>` and `migration.workflow.batch`.
 */

export const migrationReferenceId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr:migration:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function applyMigrationReference(input: {
  db: Database;
  orgId: string;
}): Promise<{ permissions: number }> {
  const { db, orgId } = input;
  registerMigrationModule();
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
          id: migrationReferenceId(`role-permission:${roleKey}:${permission}`),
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
  const id = migrationReferenceId(`workflow:${BATCH_ENTITY}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
  if (!existing) {
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: BATCH_ENTITY,
        name: 'Go-live import approval',
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [{ name: 'Second person', approver: { kind: 'role', ref: 'admin' }, slaHours: 72 }],
      },
      { id },
    );
  }
  return { permissions };
}
