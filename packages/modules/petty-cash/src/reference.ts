import { and, eq, isNull } from '@solarhr/db/orm';
import { pettyCashSettings, ruleVersions, sequenceFormats } from '@solarhr/db';
import {
  defineReferenceData,
  documentTypeOnce,
  grantOnce,
  systemActor,
  withScope,
  workflowOnce,
  type ReferenceContext,
  type WorkflowInput,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { packsReference, ruleRepository } from '@solarhr/module-rules';
import {
  BILL_DOCUMENT_TYPE,
  CANCEL_ENTITY,
  FLOAT_CHANGE_ENTITY,
  PETTY_PACK,
  REPLENISHMENT_ENTITY,
  SETTINGS_ENTITY,
  VARIANCE_ENTITY,
  VOUCHER_ENTITY,
  VOUCHER_SEQUENCE_KIND,
} from './constants';
import { PETTY_PACKS, cashPaymentLimitVersion } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerPettyCashModule } from './register';

/*
 * Petty cash's reference data (WP-43), applied once per organisation: grants on the starter roles,
 * the approval workflows (as data), the bill document type, the default limits and the cash payment
 * limit pack with its unverified value. Floats, custodians and categories are the company's own.
 */

/** The limits a site starts with; a second user approves any change. */
export const DEFAULT_SETTINGS = {
  voucherLimitPaise: 500_000n,
  varianceReviewPaise: 10_000n,
  duplicateNeedsApproval: true,
  backdateLimitDays: 30,
} as const;

const oneStep = (
  entityType: string,
  name: string,
  step: string,
  role: 'payroll' | 'director',
): WorkflowInput => ({
  entityType,
  name,
  effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
  fallbackRoleKey: 'admin',
  steps: [{ name: step, approver: { kind: 'role', ref: role }, slaHours: 48 }],
});

const WORKFLOWS: WorkflowInput[] = [
  oneStep(FLOAT_CHANGE_ENTITY, 'Petty cash float change', 'Director approval', 'director'),
  oneStep(SETTINGS_ENTITY, 'Petty cash limits', 'Director approval', 'director'),
  oneStep(CANCEL_ENTITY, 'Petty cash voucher cancellation', 'Accounts approval', 'payroll'),
  oneStep(VOUCHER_ENTITY, 'Petty cash payment', 'Accounts approval', 'payroll'),
  oneStep(VARIANCE_ENTITY, 'Petty cash count difference', 'Accounts review', 'payroll'),
  oneStep(REPLENISHMENT_ENTITY, 'Petty cash replenishment', 'Accounts approval', 'payroll'),
];

/** Returns how many role permissions were added. */
export async function applyPettyCashReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'pettycash', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'pettycash', `pettycash:workflow:${workflow.entityType}:v1`, workflow);
  }

  await documentTypeOnce(
    ctx,
    `pettycash:document-type:${BILL_DOCUMENT_TYPE}`,
    BILL_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: BILL_DOCUMENT_TYPE,
          name: 'Petty cash bill',
          allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
          maxSizeBytes: 8 * 1024 * 1024,
          sensitive: false,
          readPermission: 'pettycash.float.read',
        });
      }),
  );

  await ctx.once('pettycash:settings:default', async () => {
    const inserted = await ctx.db
      .insert(pettyCashSettings)
      .values({ orgId: ctx.orgId, ...DEFAULT_SETTINGS })
      .onConflictDoNothing()
      .returning({ id: pettyCashSettings.id });
    return inserted.length > 0;
  });

  // When the financial year of voucher numbers starts: April, as the product's other numbers.
  await ctx.once(`pettycash:sequence-format:${VOUCHER_SEQUENCE_KIND}`, async () => {
    const [format] = await ctx.db
      .select({ id: sequenceFormats.id })
      .from(sequenceFormats)
      .where(
        and(
          eq(sequenceFormats.orgId, ctx.orgId),
          eq(sequenceFormats.kind, VOUCHER_SEQUENCE_KIND),
          isNull(sequenceFormats.legalEntityId),
        ),
      );
    if (format) return false;
    await ctx.db.insert(sequenceFormats).values({
      orgId: ctx.orgId,
      legalEntityId: null,
      kind: VOUCHER_SEQUENCE_KIND,
      template: '{FY_SHORT}/{SEQ:4}',
      reset: 'yearly',
      yearStartMonth: 4,
    });
    return true;
  });

  await packsReference(ctx, 'pettycash', PETTY_PACKS);
  await ctx.once(`pettycash:rule-version:${PETTY_PACK}:v1`, async () => {
    const existing = await ctx.db
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, ctx.orgId), eq(ruleVersions.packKey, PETTY_PACK)));
    if (existing.length > 0) return false;
    await withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
      await ruleRepository(s).saveVersionRow(cashPaymentLimitVersion, { origin: 'seed' });
    });
    return true;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'pettycash',
  register: registerPettyCashModule,
  apply: async (ctx) => {
    await applyPettyCashReference(ctx);
  },
});
