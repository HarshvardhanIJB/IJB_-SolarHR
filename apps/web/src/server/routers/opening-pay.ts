import { z } from 'zod';
import { goLivePermissions } from '@solarhr/module-go-live';
import {
  discardBatch,
  openingPayPermissions as p,
  openingPayProgress,
  overview,
  personRecord,
  recordNoEarlierPay,
  reviewBatch,
  saveReturnFigures,
  saveTolerance,
  submitBatch,
  templateWorkbook,
  uploadFigures,
} from '@solarhr/module-opening-pay';
import { permissionProcedure, router } from '../trpc';

/*
 * Pay and tax of months paid before this product paid anyone. Every procedure goes through the
 * module's services, which apply permission and scope again; row-level security does the same in the
 * database. The file travels as base64 (5 MB) and is never stored. Approving, rejecting and sending
 * back go through the approval procedures.
 */

const id = z.uuid();

export const openingPayRouter = router({
  overview: permissionProcedure(p['opening_pay.figures.read']).query(({ ctx }) =>
    ctx.scope((s) => overview(s)),
  ),
  person: permissionProcedure(p['opening_pay.figures.read'])
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => personRecord(s, input.personId))),
  batch: permissionProcedure(p['opening_pay.figures.read'])
    .input(z.object({ batchId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => reviewBatch(s, input.batchId))),
  template: permissionProcedure(p['opening_pay.figures.prepare']).mutation(({ ctx }) =>
    ctx.scope(async (s) => ({
      fileName: 'earlier-months-template.xlsx',
      contentBase64: (await templateWorkbook(s)).toString('base64'),
    })),
  ),
  upload: permissionProcedure(p['opening_pay.figures.prepare'])
    .input(
      z.object({
        fileName: z.string().trim().min(1).max(200),
        contentBase64: z.string().min(1).max(7_200_000),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const { annotated, errors, warnings, ...rest } = await uploadFigures(s, {
          fileName: input.fileName,
          bytes: Buffer.from(input.contentBase64, 'base64'),
        });
        return {
          ...rest,
          errors: errors.slice(0, 200),
          warnings: warnings.slice(0, 200),
          annotatedBase64: annotated ? annotated.toString('base64') : null,
        };
      }),
    ),
  submit: permissionProcedure(p['opening_pay.figures.prepare'])
    .input(z.object({ batchId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => submitBatch(s, input.batchId))),
  discard: permissionProcedure(p['opening_pay.figures.prepare'])
    .input(z.object({ batchId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => discardBatch(s, input.batchId))),
  noEarlierPay: permissionProcedure(p['opening_pay.figures.prepare'])
    .input(z.object({ personIds: z.array(id).min(1).max(500), reason: z.string().max(300) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => recordNoEarlierPay(s, input))),
  /** The figures the approver reads off the returns already filed (amounts as text paise). */
  saveReturns: permissionProcedure(p['opening_pay.figures.approve'])
    .input(
      z.object({
        batchId: id,
        figures: z
          .array(
            z.object({
              legalEntityId: id,
              quarter: z.number().int().min(1).max(4),
              taxable: z.string().max(15).nullable(),
              tds: z.string().max(15).nullable(),
            }),
          )
          .max(200),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveReturnFigures(s, input))),
  setTolerance: permissionProcedure(p['opening_pay.figures.approve'])
    .input(z.object({ percent: z.number().int().min(0).max(100) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveTolerance(s, input))),
  /** The go-live checklist's card: counts and names, no amount. */
  progress: permissionProcedure(goLivePermissions['go_live.checklist.read']).query(({ ctx }) =>
    ctx.scope((s) => openingPayProgress(s)),
  ),
});
