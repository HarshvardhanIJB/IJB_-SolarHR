import { and, eq } from '@solarhr/db/orm';
import { benefitSettings, documentTypes } from '@solarhr/db';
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
import { DEFAULT_WINDOW_DAYS, DOCUMENT_TYPES, ENROLMENT_ENTITY } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerBenefitsModule } from './register';

/*
 * Benefits' reference data (WP-45), applied once per organisation: grants on the starter roles, the
 * approval route (HR review, as data), the two document types (read only by the person and the
 * benefits administrator) and the days each window stays open. No policy: a company adds its own.
 */

const TYPES = [
  { key: DOCUMENT_TYPES.proof, name: 'Insurance dependant proof' },
  { key: DOCUMENT_TYPES.card, name: 'Insurance card' },
] as const;

/** Returns how many role permissions were added. */
export async function applyBenefitsReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'benefits', ROLE_GRANTS);
  const orgId = ctx.orgId;
  for (const type of TYPES) {
    await documentTypeOnce(ctx, `benefits:document-type:${type.key}`, type.key, () =>
      withScope(ctx.db, systemActor(orgId), async (s) => {
        const [existing] = await s.tx
          .select({ id: documentTypes.id })
          .from(documentTypes)
          .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.key, type.key)));
        if (existing) return;
        await upsertDocumentType(s, {
          key: type.key,
          name: type.name,
          allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
          maxSizeBytes: 5 * 1024 * 1024,
          sensitive: false,
          readPermission: 'benefits.document.read',
        });
      }),
    );
  }
  await workflowOnce(ctx, 'benefits', `benefits:workflow:${ENROLMENT_ENTITY}:v1`, {
    entityType: ENROLMENT_ENTITY,
    name: 'Insurance enrolment approval',
    effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
    fallbackRoleKey: 'admin',
    steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
  });
  await ctx.once('benefits:settings', async () => {
    const inserted = await ctx.db
      .insert(benefitSettings)
      .values({
        orgId,
        joinWindowDays: DEFAULT_WINDOW_DAYS.join,
        renewalWindowDays: DEFAULT_WINDOW_DAYS.renewal,
        eventWindowDays: DEFAULT_WINDOW_DAYS.event,
      })
      .onConflictDoNothing()
      .returning({ id: benefitSettings.id });
    return inserted.length > 0;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'benefits',
  register: registerBenefitsModule,
  apply: async (ctx) => {
    await applyBenefitsReference(ctx);
  },
});
