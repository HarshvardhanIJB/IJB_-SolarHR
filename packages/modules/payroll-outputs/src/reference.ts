import { payrollOutputSettings } from '@solarhr/db';
import {
  documentTypeOnce,
  defineReferenceData,
  grantOnce,
  systemActor,
  withScope,
  workflowOnce,
  type ReferenceContext,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { DOC_TYPES, FILE_ACCESS, LAYOUT_ENTITY, RELEASE_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerPayrollOutputsModule } from './register-module';

/*
 * Payroll outputs' reference data (WP-34), applied once per organisation: grants on the starter
 * roles, the four restricted document types, the bank file release workflow (a payroll colleague
 * releases, the HR administrator is the fallback) and the output settings row. A real site starts
 * with the smallest group a cost report may show at 1 (the administrator raises it); the demo uses
 * 3. Bank layouts are the company's own (its banks' formats): the demo seed adds invented ones.
 */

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

/** Returns how many role permissions were added. */
export async function applyPayrollOutputsReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'payroll-outputs', ROLE_GRANTS);
  for (const type of DOCUMENT_TYPES) {
    await documentTypeOnce(ctx, `payroll-outputs:document-type:${type.key}`, type.key, () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: type.key,
          name: type.name,
          allowedMediaTypes: [...type.allowedMediaTypes],
          maxSizeBytes: 25 * MB,
          sensitive: true,
          readPermission: type.readPermission,
          retentionDays: type.retentionDays,
        });
      }),
    );
  }
  await workflowOnce(ctx, 'payroll-outputs', `payroll-outputs:workflow:${RELEASE_ENTITY}:v1`, {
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
  });
  // Payroll or the HR administrator proposes; an HR administrator approves, never the maker.
  await workflowOnce(ctx, 'payroll-outputs', `payroll-outputs:workflow:${LAYOUT_ENTITY}:v1`, {
    entityType: LAYOUT_ENTITY,
    name: 'Payslip, register and statement layouts (a second person)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'Approve the layout',
        approver: { kind: 'role' as const, ref: 'hr_admin' },
        slaHours: 48,
        escalateAfterHours: 48,
        escalateTo: { kind: 'role' as const, ref: 'admin' },
      },
    ],
  });
  await ctx.once('payroll-outputs:setting:payroll_output_settings', async () => {
    const inserted = await ctx.db
      .insert(payrollOutputSettings)
      .values({ orgId: ctx.orgId, costMinGroup: ctx.demo ? 3 : 1 })
      .onConflictDoNothing()
      .returning({ id: payrollOutputSettings.id });
    return inserted.length > 0;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'payroll-outputs',
  register: registerPayrollOutputsModule,
  apply: async (ctx) => {
    await applyPayrollOutputsReference(ctx);
  },
});
