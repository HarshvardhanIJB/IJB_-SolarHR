import { z } from 'zod';
import {
  confirmLateDeduction,
  decideLateDeductions,
  dismissLateDeduction,
  lateReview,
  listCodeSets,
  now,
  reverseLateDeduction,
  saveCodeSet,
} from '@solarhr/module-attendance';
// Importing the statutory module also plugs leave and period close into attendance.
import {
  downloadMuster,
  listMusterFiles,
  listMusterLayouts,
  listMusterPeriods,
  musterCodes,
  musterEntities,
  previewMuster,
  requestMuster,
  saveMusterLayout,
  saveMusterNote,
} from '@solarhr/module-statutory';
import { permissionProcedure, router } from '../trpc';

/*
 * Day codes, the late-arrival review and the company muster. Every procedure goes through the
 * modules' services, which apply permission and scope; this file validates the shape of the input.
 * Dates follow the attendance module's clock (browser tests may pin it there).
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const serverNow = (): Date => now();

const codeSet = z
  .array(
    z.object({ situation: z.string().max(40), code: z.string().max(10), name: z.string().max(80) }),
  )
  .max(100);

export const dayCodesRouter = router({
  list: permissionProcedure('attendance.policy.read').query(({ ctx }) =>
    ctx.scope((s) => listCodeSets(s)),
  ),
  save: permissionProcedure('attendance.code.manage')
    .input(z.object({ effectiveFrom: date, codes: codeSet }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveCodeSet(s, input))),
});

const decision = z.object({ personId: id, month, ordinal: z.number().int().min(1).max(31) });

export const lateArrivalsRouter = router({
  review: permissionProcedure('attendance.late.read')
    .input(z.object({ month }))
    .query(({ ctx, input }) => ctx.scope((s) => lateReview(s, input, { now: serverNow() }))),
  confirm: permissionProcedure('attendance.late.decide')
    .input(decision)
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => confirmLateDeduction(s, input, { now: serverNow() })),
    ),
  confirmMany: permissionProcedure('attendance.late.decide')
    .input(z.object({ decisions: z.array(decision).min(1).max(500) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        decideLateDeductions(
          s,
          { decisions: input.decisions.map((d) => ({ ...d, choice: 'confirm' as const })) },
          { now: serverNow() },
        ),
      ),
    ),
  reverse: permissionProcedure('attendance.late.reverse')
    .input(decision.extend({ reason: z.string().max(500) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => reverseLateDeduction(s, input, { now: serverNow() })),
    ),
  dismiss: permissionProcedure('attendance.late.decide')
    .input(decision.extend({ reason: z.string().max(500) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => dismissLateDeduction(s, input, { now: serverNow() })),
    ),
});

const musterRead = permissionProcedure('statutory.muster.read');
const layoutManage = permissionProcedure('statutory.muster_layout.manage');
const cycle = z.object({ legalEntityId: id, periodId: id });
const layoutKey = z.string().max(41);
const definition = z.record(z.string(), z.unknown());

export const musterRouter = router({
  entities: musterRead.query(({ ctx }) => ctx.scope((s) => musterEntities(s))),
  periods: musterRead
    .input(z.object({ legalEntityId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listMusterPeriods(s, input))),
  codes: musterRead
    .input(z.object({ asOf: date }))
    .query(({ ctx, input }) => ctx.scope((s) => musterCodes(s, input))),
  layouts: musterRead.query(({ ctx }) => ctx.scope((s) => listMusterLayouts(s))),
  preview: musterRead
    .input(cycle.extend({ layoutKey }))
    .query(({ ctx, input }) => ctx.scope((s) => previewMuster(s, input, { now: serverNow() }))),
  /** A layout that is not saved yet, shown as it would come out. */
  tryLayout: layoutManage
    .input(cycle.extend({ definition }))
    .mutation(({ ctx, input }) => ctx.scope((s) => previewMuster(s, input, { now: serverNow() }))),
  saveLayout: layoutManage
    .input(z.object({ key: layoutKey, name: z.string().max(80), definition }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveMusterLayout(s, input))),
  request: musterRead
    .input(cycle.extend({ layoutKey, format: z.enum(['xlsx', 'pdf']) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestMuster(s, input, {}, { now: serverNow() })),
    ),
  files: musterRead
    .input(z.object({ legalEntityId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listMusterFiles(s, input))),
  download: musterRead
    .input(z.object({ fileId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadMuster(s, input))),
  saveNote: permissionProcedure('statutory.muster_note.write')
    .input(
      cycle.extend({
        personId: id,
        field: z.string().max(30),
        value: z.string().max(200),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveMusterNote(s, input))),
});
