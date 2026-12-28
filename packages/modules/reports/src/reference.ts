import {
  defineReferenceData,
  documentTypeOnce,
  grantOnce,
  systemActor,
  withScope,
  type ReferenceContext,
} from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import {
  CSV_TYPE,
  DELIVERY_DOCUMENT_TYPE,
  DOCUMENT_TYPE,
  FILE_ACCESS,
  XLSX_TYPE,
} from './constants';
import { ROLE_GRANTS } from './permissions';
import { registerReportsModule } from './register-module';

/*
 * The reports module's reference data, applied once per organisation: who may open and download
 * reports and which dashboard each role has, and the restricted type the worker's files are stored
 * as. Nothing invented.
 */

/** Returns how many role permissions were added. */
export async function applyReportsReference(ctx: ReferenceContext): Promise<number> {
  const permissions = await grantOnce(ctx, 'reports', ROLE_GRANTS);
  await documentTypeOnce(ctx, `reports:document-type:${DOCUMENT_TYPE}`, DOCUMENT_TYPE, () =>
    withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
      await upsertDocumentType(s, {
        key: DOCUMENT_TYPE,
        name: 'Report export',
        allowedMediaTypes: [XLSX_TYPE, 'application/pdf'],
        maxSizeBytes: 50 * 1024 * 1024,
        sensitive: true,
        readPermission: FILE_ACCESS,
        // The worker removes the stored file after a few days; nobody is asked to purge it later.
        retentionDays: null,
      });
    }),
  );
  await documentTypeOnce(
    ctx,
    `reports:document-type:${DELIVERY_DOCUMENT_TYPE}`,
    DELIVERY_DOCUMENT_TYPE,
    () =>
      withScope(ctx.db, systemActor(ctx.orgId), async (s) => {
        await upsertDocumentType(s, {
          key: DELIVERY_DOCUMENT_TYPE,
          name: 'Scheduled report',
          allowedMediaTypes: [XLSX_TYPE, CSV_TYPE],
          maxSizeBytes: 50 * 1024 * 1024,
          sensitive: true,
          readPermission: FILE_ACCESS,
          // The worker removes the stored file after its days are over.
          retentionDays: null,
        });
      }),
  );
  return permissions;
}

export const reference = defineReferenceData({
  module: 'reports',
  register: registerReportsModule,
  apply: async (ctx) => {
    await applyReportsReference(ctx);
  },
});
