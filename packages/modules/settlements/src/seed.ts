import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import { approvalWorkflows, rolePermissions, roles, type Database } from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import {
  APPROVE_ENTITY,
  BONUS_ENTITY,
  BONUS_REGISTER_DOC_TYPE,
  REGISTER_FILE_ACCESS,
  STATEMENT_DOC_TYPE,
  STATEMENT_FILE_ACCESS,
  VERIFY_ENTITY,
} from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerSettlementsModule } from './register';
import { ensureSettlementPacks } from './seed-packs';

/*
 * Seed for the settlements module (WP-37): permissions on the starter roles, the three approval
 * workflows (one step each, held as data), the statement document type (read only through this
 * module) and the settlement policy pack with an invented demo version. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:settlements:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const WORKFLOWS = [
  {
    entityType: VERIFY_ENTITY,
    name: 'Final settlement verification (payroll team)',
    fallbackRoleKey: 'hr_admin',
    approver: { kind: 'role' as const, ref: 'payroll' },
  },
  {
    entityType: APPROVE_ENTITY,
    name: 'Final settlement approval (HR administrator)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
  {
    entityType: BONUS_ENTITY,
    name: 'Statutory bonus run approval (HR administrator)',
    fallbackRoleKey: 'admin',
    approver: { kind: 'role' as const, ref: 'hr_admin' },
  },
];

const MB = 1024 * 1024;

export async function seedSettlements(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number }> {
  registerSettlementsModule();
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
          id: demoId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      permissions += inserted.length;
    }
  }
  for (const workflow of WORKFLOWS) {
    const id = demoId(`workflow:${workflow.entityType}:v1`);
    const [existing] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: workflow.fallbackRoleKey,
        steps: [
          {
            name: workflow.name.replace(/ \(.*\)$/, ''),
            approver: workflow.approver,
            slaHours: 24,
            escalateAfterHours: 24,
            escalateTo: { kind: 'role' as const, ref: 'admin' },
          },
        ],
      },
      { id },
    );
  }
  await withScope(db, systemActor(orgId), async (s) => {
    await upsertDocumentType(s, {
      key: STATEMENT_DOC_TYPE,
      name: 'Full and final settlement statement',
      allowedMediaTypes: ['application/pdf'],
      maxSizeBytes: 10 * MB,
      sensitive: true,
      readPermission: STATEMENT_FILE_ACCESS,
      retentionDays: 8 * 365,
    });
    await upsertDocumentType(s, {
      key: BONUS_REGISTER_DOC_TYPE,
      name: 'Bonus register',
      allowedMediaTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      maxSizeBytes: 10 * MB,
      sensitive: true,
      readPermission: REGISTER_FILE_ACCESS,
      retentionDays: 8 * 365,
    });
  });
  await ensureSettlementPacks(db, orgId, { withDemoValues: options.demoData !== false });
  return { permissions };
}
