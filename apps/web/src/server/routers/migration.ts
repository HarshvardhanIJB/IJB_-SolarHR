import { z } from 'zod';
import { createTemplate, getImportSpec } from '@solarhr/core/excel';
import {
  STAGED_SPECS,
  checklist,
  discardBatch,
  getBatch,
  listBatches,
  migrationPermissions as p,
  reconciliation,
  submitBatch,
  uploadBatch,
} from '@solarhr/module-migration';
import { permissionProcedure, router } from '../trpc';

/*
 * Data migration (WP-64). Files travel as base64 (5 MB). The file itself is never stored: the upload
 * reads it, runs the dry run and keeps the parsed rows sealed until a second person approves or the
 * batch is dropped. Every procedure needs an organisation-wide grant (the services check it again);
 * uploading also needs the spec's own import permission. Totals of pay come back only to someone who
 * holds the pay permission organisation-wide.
 */

const id = z.uuid();
const specKey = z.enum(STAGED_SPECS as [string, ...string[]]);

export const migrationRouter = router({
  checklist: permissionProcedure(p['migration.checklist.read']).query(({ ctx }) =>
    ctx.scope((s) => checklist(s)),
  ),
  reconciliation: permissionProcedure(p['migration.checklist.read']).query(({ ctx }) =>
    ctx.scope((s) => reconciliation(s)),
  ),
  batches: permissionProcedure(p['migration.checklist.read']).query(({ ctx }) =>
    ctx.scope((s) => listBatches(s)),
  ),
  batch: permissionProcedure(p['migration.checklist.read'])
    .input(z.object({ batchId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getBatch(s, input.batchId))),
  template: permissionProcedure(p['migration.batch.upload'])
    .input(z.object({ specKey }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({
        fileName: `${input.specKey}-template.xlsx`,
        contentBase64: (await createTemplate(s, getImportSpec(input.specKey))).toString('base64'),
      })),
    ),
  upload: permissionProcedure(p['migration.batch.upload'])
    .input(
      z.object({
        specKey,
        fileName: z.string().trim().min(1).max(200),
        contentBase64: z.string().min(1).max(7_200_000),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const result = await uploadBatch(s, {
          specKey: input.specKey,
          fileName: input.fileName,
          bytes: Buffer.from(input.contentBase64, 'base64'),
        });
        const { annotated, errors, warnings, ...rest } = result;
        return {
          ...rest,
          errors: errors.slice(0, 200),
          warnings: warnings.slice(0, 200),
          annotatedBase64: annotated ? annotated.toString('base64') : null,
        };
      }),
    ),
  submit: permissionProcedure(p['migration.batch.upload'])
    .input(z.object({ batchId: id, acceptExceptions: z.boolean().optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        submitBatch(s, input.batchId, {
          ...(input.acceptExceptions === undefined
            ? {}
            : { acceptExceptions: input.acceptExceptions }),
        }),
      ),
    ),
  discard: permissionProcedure(p['migration.batch.upload'])
    .input(z.object({ batchId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => discardBatch(s, input.batchId))),
});
