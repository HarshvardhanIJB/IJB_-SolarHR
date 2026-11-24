import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  payrollBankLayouts,
  payrollOutputSettings,
  rolePermissions,
  roles,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { DEMO_LAYOUTS } from './demo-layouts';
import { DOC_TYPES, FILE_ACCESS, RELEASE_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerPayrollOutputsModule } from './register-module';

/*
 * Demo data for the invented organisation (WP-34): permissions on the starter roles, the five
 * restricted document types, the bank file release workflow (a payroll colleague releases, the HR
 * administrator is the fallback), two invented demo bank layouts and the smallest group a cost report
 * may show. Idempotent. Every value is INVENTED demo data; a company enters its own.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:payroll-outputs:${name}`).digest('hex');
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
    key: DOC_TYPES.payslip,
    name: 'Payslip',
    allowedMediaTypes: ['application/pdf'],
    readPermission: FILE_ACCESS.payslip,
    retentionDays: 8 * 365,
  },
  {
    key: DOC_TYPES.register,
    name: 'Salary register',
    allowedMediaTypes: [OOXML, 'application/pdf'],
    readPermission: FILE_ACCESS.output,
    retentionDays: 8 * 365,
  },
  {
    key: DOC_TYPES.bankFile,
    name: 'Bank payout file',
    allowedMediaTypes: ['text/csv', 'text/plain'],
    readPermission: FILE_ACCESS.bank,
    retentionDays: 8 * 365,
  },
  {
    key: DOC_TYPES.journal,
    name: 'Payroll journal',
    allowedMediaTypes: [OOXML, 'text/plain'],
    readPermission: FILE_ACCESS.output,
    retentionDays: 8 * 365,
  },
] as const;

export async function seedPayrollOutputs(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; layouts: number }> {
  registerPayrollOutputsModule();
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
        sensitive: true,
        readPermission: type.readPermission,
        retentionDays: type.retentionDays,
      });
  });
  const workflowId = demoId(`workflow:${RELEASE_ENTITY}:v1`);
  const [existing] = await db
    .select({ id: approvalWorkflows.id })
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, workflowId)));
  if (!existing)
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: RELEASE_ENTITY,
        name: 'Bank file release (a second payroll person)',
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'hr_admin',
        steps: [
          {
            name: 'Release the bank file',
            approver: { kind: 'role' as const, ref: 'payroll' },
            slaHours: 24,
            escalateAfterHours: 24,
            escalateTo: { kind: 'role' as const, ref: 'hr_admin' },
          },
        ],
      },
      { id: workflowId },
    );
  let layouts = 0;
  for (const layout of DEMO_LAYOUTS) {
    const inserted = await db
      .insert(payrollBankLayouts)
      .values({
        id: demoId(`layout:${layout.key}`),
        orgId,
        key: layout.key,
        name: layout.name,
        definition: layout.definition as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing()
      .returning({ id: payrollBankLayouts.id });
    layouts += inserted.length;
  }
  await db
    .insert(payrollOutputSettings)
    .values({ orgId, costMinGroup: options.demoData === false ? 1 : 3 })
    .onConflictDoNothing();
  return { permissions, layouts };
}
