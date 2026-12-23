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
import { packsReference } from '@solarhr/module-rules';
import { DOCUMENT_TYPES, RECOVERY_ENTITY, WRITE_OFF_ENTITY } from './constants';
import { assetPolicyPack } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerAssetsModule } from './register-module';

/*
 * Assets' reference data, applied once per organisation: grants on the starter roles, the approval
 * workflows (as data), the document types and the asset policy pack (its shape only). Asset types,
 * kits, equipment and policy values are the company's own: a real site enters them; the demo seed
 * adds invented ones.
 */

const WORKFLOWS = [
  { entityType: RECOVERY_ENTITY, name: 'Asset recovery at exit', step: 'HR review' },
  { entityType: WRITE_OFF_ENTITY, name: 'Asset write-off', step: 'HR review' },
];

const FILES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const TYPES = [
  [DOCUMENT_TYPES.photo, 'Asset photo', FILES.slice(1)],
  [DOCUMENT_TYPES.purchase, 'Asset purchase record', FILES],
  [DOCUMENT_TYPES.handover, 'Asset handover', ['application/pdf']],
] as const;

/** Returns how many role permissions were added. */
export async function applyAssetsReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'assets', ROLE_GRANTS);
  for (const workflow of WORKFLOWS) {
    await workflowOnce(ctx, 'assets', `assets:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'admin',
      steps: [{ name: workflow.step, approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
    });
  }

  for (const [key, name, media] of TYPES) {
    await documentTypeOnce(ctx, `assets:document-type:${key}`, key, () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key,
          name,
          allowedMediaTypes: [...media],
          maxSizeBytes: 8 * 1024 * 1024,
          sensitive: false,
        });
      }),
    );
  }

  await packsReference(ctx, 'assets', [assetPolicyPack]);
  return permissions;
}

export const reference = defineReferenceData({
  module: 'assets',
  register: registerAssetsModule,
  apply: async (ctx) => {
    await applyAssetsReference(ctx);
  },
});
