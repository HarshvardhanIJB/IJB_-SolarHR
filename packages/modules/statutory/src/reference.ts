import { statutorySettings } from '@solarhr/db';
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
import { CHALLAN_ENTITY, DOC_TYPES, FILE_ACCESS } from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerStatutoryModule } from './register-module';

/*
 * Statutory's reference data (WP-36), applied once per organisation: grants on the starter roles,
 * the three document types (two restricted), the challan confirmation workflow (HR confirms; the
 * person who recorded it cannot) and the calendar settings row (schema defaults). The return file
 * layouts and register formats stay demo data: they are UNVERIFIED structure, and a company adds
 * its own once a consultant has confirmed them.
 */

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

/** Returns how many role permissions were added. */
export async function applyStatutoryReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'statutory', ROLE_GRANTS);
  for (const type of DOCUMENT_TYPES) {
    await documentTypeOnce(ctx, `statutory:document-type:${type.key}`, type.key, () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: type.key,
          name: type.name,
          allowedMediaTypes: [...type.allowedMediaTypes],
          maxSizeBytes: 25 * MB,
          sensitive: type.sensitive,
          readPermission: type.readPermission,
          retentionDays: 8 * 365,
        });
      }),
    );
  }
  await workflowOnce(ctx, 'statutory', `statutory:workflow:${CHALLAN_ENTITY}:v1`, {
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
  });
  await ctx.once('statutory:setting:statutory_settings', async () => {
    const inserted = await ctx.db
      .insert(statutorySettings)
      .values({ orgId: ctx.orgId })
      .onConflictDoNothing()
      .returning({ id: statutorySettings.id });
    return inserted.length > 0;
  });
  return permissions;
}

export const reference = defineReferenceData({
  module: 'statutory',
  register: registerStatutoryModule,
  apply: async (ctx) => {
    await applyStatutoryReference(ctx);
  },
});
