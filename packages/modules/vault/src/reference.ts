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
import {
  EXPORT_DOCUMENT_TYPE,
  EXPORT_ENTITY,
  EXPORT_FILE_ACCESS,
  EXPORT_PART_LIMIT_BYTES,
  POLICY_ENTITY,
  RELEASE_ENTITY,
} from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerVaultModule } from './register';

/*
 * The vault's reference data, applied once per organisation: who may do what, the three approvals
 * (each decided by a director, the HR administrator when a director proposed it) and the restricted
 * type the worker's bundles are stored as. No checklist and no signature policy: both are the
 * company's own to set.
 */

const workflows = [
  { entityType: POLICY_ENTITY, name: 'Signature methods' },
  { entityType: RELEASE_ENTITY, name: 'Release of a legal hold' },
  { entityType: EXPORT_ENTITY, name: 'Export of records' },
];

/** Returns how many role permissions were added. */
export async function applyVaultReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'vault', ROLE_GRANTS);
  for (const workflow of workflows) {
    await workflowOnce(ctx, 'vault', `vault:workflow:${workflow.entityType}:v1`, {
      entityType: workflow.entityType,
      name: workflow.name,
      effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
      fallbackRoleKey: 'hr_admin',
      steps: [{ name: 'Director', approver: { kind: 'role', ref: 'director' }, slaHours: 72 }],
    });
  }
  await documentTypeOnce(
    ctx,
    `vault:document-type:${EXPORT_DOCUMENT_TYPE}`,
    EXPORT_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: EXPORT_DOCUMENT_TYPE,
          name: 'Records export',
          allowedMediaTypes: ['application/zip'],
          maxSizeBytes: EXPORT_PART_LIMIT_BYTES,
          sensitive: true,
          readPermission: EXPORT_FILE_ACCESS,
          // The worker removes the bundle when it expires; nobody is asked to purge it later.
          retentionDays: null,
        });
      }),
  );
  return permissions;
}

export const reference = defineReferenceData({
  module: 'vault',
  register: registerVaultModule,
  apply: async (ctx) => {
    await applyVaultReference(ctx);
  },
});
