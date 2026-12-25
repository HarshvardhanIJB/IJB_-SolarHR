import { z } from 'zod';
import { corePermissions as core, getBranding, proposeBrandingChange } from '@solarhr/core';
import {
  layoutInForce,
  requireReadableEntity,
  layoutScreenData,
  listLayoutVersions,
  pendingLayouts,
  previewDocument,
  proposeLayout,
} from '@solarhr/module-payroll-outputs';
import { LAYOUT_DOCUMENTS } from '@solarhr/module-payroll-outputs/pure';
import { payrollRunNow, payrollRunToday } from '@solarhr/module-payroll-run';
import { previewStatement } from '@solarhr/module-settlements';
import { permissionProcedure, router } from '../trpc';

/*
 * A company's own payslip, salary register and settlement statement: the layouts (one person
 * proposes, a second approves), a preview on invented people, and the logo and letterhead of each
 * legal entity. The services apply permission and scope; this file validates the shape of input.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const document = z.enum(LAYOUT_DOCUMENTS);
const entity = id.nullable();
/** A layout as the screen sends it: the service checks every part of it. */
const layout = z.record(z.string(), z.unknown());

const picture = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    mediaType: z.enum(['image/png', 'image/jpeg']),
    /** At most 2 MB, as text. */
    contentBase64: z.string().min(1).max(2_800_000),
  })
  .nullable()
  .optional();

const bytesOf = (file: z.infer<typeof picture>) =>
  file
    ? {
        fileName: file.fileName,
        mediaType: file.mediaType,
        bytes: Buffer.from(file.contentBase64, 'base64'),
      }
    : file;

export const payDocuments = router({
  setup: permissionProcedure('payroll.doclayout.read').query(({ ctx }) =>
    ctx.scope(async (s) => {
      const today = await payrollRunToday(s, payrollRunNow());
      return { today, ...(await layoutScreenData(s, { today })) };
    }),
  ),
  versions: permissionProcedure('payroll.doclayout.read')
    .input(z.object({ document, legalEntityId: entity }))
    .query(({ ctx, input }) => ctx.scope((s) => listLayoutVersions(s, input))),
  /** The layout a document of today is drawn with: a company's, or the product's own. */
  current: permissionProcedure('payroll.doclayout.read')
    .input(z.object({ document, legalEntityId: entity }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => {
        await requireReadableEntity(s, input.legalEntityId);
        return layoutInForce(
          s,
          input.document,
          input.legalEntityId,
          await payrollRunToday(s, payrollRunNow()),
        );
      }),
    ),
  preview: permissionProcedure('payroll.doclayout.read')
    .input(z.object({ document, legalEntityId: entity, layout }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        input.document === 'settlement'
          ? previewStatement(s, input)
          : previewDocument(s, { ...input, document: input.document }),
      ),
    ),
  pending: permissionProcedure('payroll.doclayout.read').query(({ ctx }) =>
    ctx.scope((s) => pendingLayouts(s)),
  ),
  propose: permissionProcedure('payroll.doclayout.manage')
    .input(
      z.object({
        document,
        legalEntityId: entity,
        effectiveFrom: date,
        layout,
        note: z.string().max(500).nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeLayout(s, input))),
  branding: router({
    get: permissionProcedure(core['core.entity.manage'])
      .input(z.object({ entityId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getBranding(s, input.entityId))),
    propose: permissionProcedure(core['core.entity.manage'])
      .input(
        z.object({
          entityId: id,
          logo: picture,
          letterhead: picture,
          reason: z.string().max(500).nullish(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope(async (s) => {
          const { request, approvalRequestId } = await proposeBrandingChange(s, {
            entityId: input.entityId,
            logo: bytesOf(input.logo),
            letterhead: bytesOf(input.letterhead),
            reason: input.reason,
          });
          return { changeId: request.id, approvalRequestId };
        }),
      ),
  }),
});
