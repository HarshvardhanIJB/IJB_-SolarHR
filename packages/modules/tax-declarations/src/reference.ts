import { taxDeclarationSettings } from '@solarhr/db';
import {
  defineReferenceData,
  documentTypeOnce,
  grantOnce,
  systemActor,
  withScope,
  workflowOnce,
  type ReferenceContext,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { PROOF_ACCESS, PROOF_TYPE, REOPEN_ENTITY, WINDOW_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerTaxDeclarationsModule } from './register';

/*
 * The module's reference data, applied once per organisation: grants on the starter roles, the
 * restricted proof document type, the two approval routes (the HR administrator approves new
 * dates; a second payroll user approves a reopening) and the settings row. The dates of a tax year
 * are the company's own and are entered on the screen.
 */

/** Onboarding's starter tax heads and the pack head each prefills (rent has no months or city). */
export const ONBOARDING_HEADS: Record<string, string> = {
  savings: 'investments',
  medical_insurance: 'health_self',
  housing_loan_interest: 'self_occupied_interest',
  education_loan_interest: 'education_loan_interest',
  pension_contribution: 'nps_employee',
};

const MB = 1024 * 1024;

export async function applyTaxDeclarationsReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'tax-declarations', ROLE_GRANTS);
  await documentTypeOnce(ctx, `tax-declarations:document-type:${PROOF_TYPE}`, PROOF_TYPE, () =>
    withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
      await upsertDocumentType(s, {
        key: PROOF_TYPE,
        name: 'Tax proof',
        allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
        maxSizeBytes: 10 * MB,
        sensitive: true,
        readPermission: PROOF_ACCESS,
        retentionDays: 8 * 365,
      });
    }),
  );
  await workflowOnce(ctx, 'tax-declarations', `tax-declarations:workflow:${WINDOW_ENTITY}:v1`, {
    entityType: WINDOW_ENTITY,
    name: 'Tax declaration dates (HR administrator)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [
      {
        name: 'Approve the dates',
        approver: { kind: 'role' as const, ref: 'hr_admin' },
        slaHours: 48,
        escalateAfterHours: 48,
        escalateTo: { kind: 'role' as const, ref: 'admin' },
      },
    ],
  });
  await workflowOnce(ctx, 'tax-declarations', `tax-declarations:workflow:${REOPEN_ENTITY}:v1`, {
    entityType: REOPEN_ENTITY,
    name: 'Reopening a tax regime (a second payroll person)',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'hr_admin',
    steps: [
      {
        name: 'Approve the reopening',
        approver: { kind: 'role' as const, ref: 'payroll' },
        slaHours: 24,
        escalateAfterHours: 24,
        escalateTo: { kind: 'role' as const, ref: 'hr_admin' },
      },
    ],
  });
  await ctx.once('tax-declarations:setting:tax_declaration_settings', async () => {
    const inserted = await ctx.db
      .insert(taxDeclarationSettings)
      .values({ orgId: ctx.orgId, joinerDays: 30, onboardingHeads: ONBOARDING_HEADS })
      .onConflictDoNothing()
      .returning({ id: taxDeclarationSettings.id });
    return inserted.length > 0;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'tax-declarations',
  register: registerTaxDeclarationsModule,
  apply: async (ctx) => {
    await applyTaxDeclarationsReference(ctx);
  },
});
