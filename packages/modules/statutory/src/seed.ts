import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  rolePermissions,
  roles,
  statutoryLayouts,
  statutoryRegisterTemplates,
  statutorySettings,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { CHALLAN_ENTITY, DOC_TYPES, FILE_ACCESS } from './constants';
import { DEMO_LAYOUTS, DEMO_REGISTERS } from './demo-layouts';
import { ROLE_GRANTS } from './permissions';
import { registerStatutoryModule } from './register-module';

/*
 * Demo data for the invented organisation (WP-36): permissions on the starter roles, the three
 * document types (two restricted), the challan confirmation workflow (HR confirms; the person who
 * recorded it cannot), calendar settings, and the demo layouts and register formats. The layouts
 * and formats are UNVERIFIED structure built from what is commonly published: a company replaces
 * them, as new versions, once a consultant has confirmed them. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:statutory:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const MB = 1024 * 1024;
const OOXML = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const DOCUMENT_TYPES = [
  {
    key: DOC_TYPES.file,
    name: 'Statutory return file',
    allowedMediaTypes: ['text/plain', OOXML],
    readPermission: FILE_ACCESS.file,
    sensitive: true,
  },
  {
    key: DOC_TYPES.register,
    name: 'Statutory register',
    allowedMediaTypes: [OOXML, 'application/pdf'],
    readPermission: FILE_ACCESS.register,
    sensitive: true,
  },
  {
    key: DOC_TYPES.proof,
    name: 'Challan or acknowledgement',
    allowedMediaTypes: ['application/pdf', 'image/png', 'image/jpeg'],
    readPermission: 'statutory.filing.read',
    sensitive: false,
  },
] as const;

export async function seedStatutory(
  db: Database,
  orgId: string,
): Promise<{ permissions: number; layouts: number; registers: number }> {
  registerStatutoryModule();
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
  await withScope(db, systemActor(orgId), async (s) => {
    for (const type of DOCUMENT_TYPES)
      await upsertDocumentType(s, {
        key: type.key,
        name: type.name,
        allowedMediaTypes: [...type.allowedMediaTypes],
        maxSizeBytes: 25 * MB,
        sensitive: type.sensitive,
        readPermission: type.readPermission,
        retentionDays: 8 * 365,
      });
  });
  const workflowId = demoId(`workflow:${CHALLAN_ENTITY}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, workflowId)));
  if (!existing)
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: CHALLAN_ENTITY,
        name: 'Challan or acknowledgement record (HR confirms)',
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [
          {
            name: 'Confirm the challan record',
            approver: { kind: 'role' as const, ref: 'hr_admin' },
            slaHours: 48,
            escalateAfterHours: 48,
            escalateTo: { kind: 'role' as const, ref: 'admin' },
          },
        ],
      },
      { id: workflowId },
    );
  await db.insert(statutorySettings).values({ orgId }).onConflictDoNothing();
  let layouts = 0;
  for (const layout of DEMO_LAYOUTS) {
    const inserted = await db
      .insert(statutoryLayouts)
      .values({
        id: demoId(`layout:${layout.key}:1`),
        orgId,
        key: layout.key,
        kind: layout.definition.kind,
        name: layout.name,
        stateCode: null,
        version: 1,
        definition: layout.definition as unknown as Record<string, unknown>,
        effectiveFrom: '2024-04-01',
        verified: false,
      })
      .onConflictDoNothing()
      .returning({ id: statutoryLayouts.id });
    layouts += inserted.length;
  }
  let registers = 0;
  for (const register of DEMO_REGISTERS) {
    const inserted = await db
      .insert(statutoryRegisterTemplates)
      .values({
        id: demoId(`register:${register.key}:1`),
        orgId,
        key: register.key,
        kind: register.template.kind,
        name: register.name,
        stateCode: null,
        version: 1,
        definition: register.template as unknown as Record<string, unknown>,
        effectiveFrom: '2024-04-01',
        verified: false,
      })
      .onConflictDoNothing()
      .returning({ id: statutoryRegisterTemplates.id });
    registers += inserted.length;
  }
  return { permissions, layouts, registers };
}
