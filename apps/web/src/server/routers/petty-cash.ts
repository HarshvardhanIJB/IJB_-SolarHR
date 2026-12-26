import { z } from 'zod';
import {
  billDownload,
  cancelHandover,
  cashCheck,
  closeDay,
  completeBillUpload,
  discardDraft,
  earliestDate,
  exportCashBook,
  exportRegister,
  floatDetail,
  getChange,
  getDayClose,
  getDraft,
  getReplenishment,
  getSettings,
  getVoucher,
  handoversToSign,
  listFloats,
  mayExportAny,
  pettyCashToday,
  pettyCashWork,
  postDraft,
  proposeCallOff,
  proposeFloat,
  proposeLimit,
  proposeSettings,
  proposeTopUp,
  receiveCash,
  receiveReplenishment,
  requestBillUpload,
  requestCancel,
  requestReplenishment,
  saveDraft,
  signHandover,
  startHandover,
  voucherRegister,
  VOUCHER_TYPES,
  yearStartOn,
  floatOptions,
} from '@solarhr/module-petty-cash';
import { listDimensions, storedUpload } from '@solarhr/module-expenses';
import { positionInput } from '../position-input';
import { permissionProcedure, router } from '../trpc';

/*
 * Petty cash (WP-43). Every procedure requires a permission here and goes through the module's
 * services, which apply scope and the custodian rule. Amounts travel as text paise both ways.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paise = z
  .string()
  .regex(/^\d{1,12}$/)
  .transform((v) => BigInt(v));
const denominations = z.record(z.string().regex(/^\d{1,7}$/), z.number().int().min(0).max(100_000));

const read = permissionProcedure('pettycash.float.read');
const record = permissionProcedure('pettycash.voucher.record');
const manage = permissionProcedure('pettycash.float.manage');
const exporting = permissionProcedure('pettycash.register.export');
const settingsRead = permissionProcedure('pettycash.settings.read');
const settingsManage = permissionProcedure('pettycash.settings.manage');

/** What waits on the signed-in custodian: the home screen asks for this apart from its own load. */
const home = router({
  waiting: record.query(({ ctx }) => ctx.scope((s) => pettyCashWork(s))),
});

/** Approved cash that never arrived, called off by accounts (a second person approves). */
const callOff = manage
  .input(
    z.object({
      floatId: id,
      changeId: id.nullish(),
      replenishmentId: id.nullish(),
      reason: z.string().max(300),
    }),
  )
  .mutation(({ ctx, input }) => ctx.scope((s) => proposeCallOff(s, input)));

const floats = router({
  list: read.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      floats: await listFloats(s),
      canExport: await mayExportAny(s),
      handovers: await handoversToSign(s),
    })),
  ),
  get: read
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => floatDetail(s, input.id))),
  options: read.query(({ ctx }) => ctx.scope((s) => floatOptions(s))),
  propose: manage
    .input(
      z.object({
        code: z.string().max(12),
        name: z.string().max(80),
        legalEntityId: id,
        locationId: id,
        custodianPersonId: id,
        limitPaise: paise,
        openingPaise: paise,
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeFloat(s, input))),
  proposeLimit: manage
    .input(z.object({ floatId: id, limitPaise: paise, reason: z.string().max(300) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeLimit(s, input))),
  proposeTopUp: manage
    .input(z.object({ floatId: id, amountPaise: paise, reason: z.string().max(300) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeTopUp(s, input))),
  callOff,
  receive: record
    .input(z.object({ changeId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({ label: (await receiveCash(s, input.changeId)).label })),
    ),
});

const changes = router({
  get: read
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getChange(s, input.id))),
});

const handovers = router({
  start: read
    .input(
      z.object({
        floatId: id,
        incomingPersonId: id,
        denominations,
        reason: z.string().max(500).nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => startHandover(s, input))),
  sign: record
    .input(z.object({ changeId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => signHandover(s, input.changeId))),
  cancel: read
    .input(z.object({ changeId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelHandover(s, input.changeId))),
});

const draftInput = z.object({
  fromReading: z.boolean().optional(),
  floatId: id,
  draftId: id.nullish(),
  type: z.enum(VOUCHER_TYPES),
  txnDate: date,
  party: z.string().max(120),
  purpose: z.string().max(300),
  categoryCode: z.string().min(1).max(32),
  amountPaise: paise,
  billNumber: z.string().max(60).nullish(),
  projectCode: z.string().max(32).nullish(),
  costCentreCode: z.string().max(32).nullish(),
});

const fileInput = z.object({
  draftId: id,
  fileName: z.string().min(1).max(200),
  mediaType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
});

const registerInput = z.object({ floatId: id.optional(), from: date, to: date });

const vouchers = router({
  formOptions: record.input(z.object({ floatId: id })).query(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const detail = await floatDetail(s, input.floatId);
      const dimensions = await listDimensions(s, { activeOnly: true });
      const settings = await getSettings(s);
      const of = (kind: string) =>
        dimensions.filter((d) => d.kind === kind).map((d) => ({ code: d.code, name: d.name }));
      return {
        float: detail.float,
        today: detail.today,
        earliestDate: await earliestDate(s, input.floatId, detail.today),
        canRecord: detail.canRecord,
        earlierOpenDay: detail.earlierOpenDay,
        categories: of('category'),
        projects: of('project'),
        costCentres: of('cost_centre'),
        voucherLimitPaise: settings.voucherLimitPaise.toString(),
      };
    }),
  ),
  draft: read
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getDraft(s, input.id))),
  save: record
    .input(draftInput)
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({ draftId: (await saveDraft(s, input)).id })),
    ),
  discard: record
    .input(z.object({ draftId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => discardDraft(s, input.draftId))),
  post: record
    .input(z.object({ draftId: id, duplicateReason: z.string().max(300).nullish() }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const result = await postDraft(s, input.draftId, {
          duplicateReason: input.duplicateReason,
        });
        return result.status === 'posted'
          ? {
              ...result,
              cashLimit: result.cashLimit
                ? {
                    limitPaise: result.cashLimit.limitPaise.toString(),
                    verified: result.cashLimit.verified,
                  }
                : null,
            }
          : result;
      }),
    ),
  /** The income-tax warning before posting. */
  cashCheck: record
    .input(z.object({ floatId: id, party: z.string().max(120), date, amountPaise: paise }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const limit = await cashCheck(s, input);
        return { limitPaise: limit ? limit.limitPaise.toString() : null };
      }),
    ),
  requestUpload: record
    .input(fileInput)
    .mutation(({ ctx, input: { draftId, ...file } }) =>
      ctx.scope((s) => requestBillUpload(s, draftId, file)),
    ),
  completeUpload: record
    .input(z.object({ draftId: id, intentId: id, position: positionInput.optional() }))
    .mutation(async ({ ctx, input }) =>
      storedUpload(
        await ctx.scope((s) =>
          completeBillUpload(s, input.draftId, input.intentId, {}, input.position),
        ),
      ),
    ),
  download: read
    .input(z.object({ voucherId: id.nullish(), draftId: id.nullish() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => billDownload(s, input))),
  register: read
    .input(registerInput)
    .query(({ ctx, input }) => ctx.scope((s) => voucherRegister(s, input))),
  get: read
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getVoucher(s, input.id))),
  cancel: read
    .input(z.object({ voucherId: id, reason: z.string().max(300) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestCancel(s, input.voucherId, input.reason)),
    ),
  today: read.query(({ ctx }) =>
    ctx.scope(async (s) => {
      const today = await pettyCashToday(s);
      return { today, yearStart: await yearStartOn(s, null, today) };
    }),
  ),
});

const days = router({
  get: read
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getDayClose(s, input.id))),
  close: record
    .input(
      z.object({ floatId: id, day: date, denominations, reason: z.string().max(500).nullish() }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const row = await closeDay(s, input);
        return {
          id: row.id,
          variancePaise: row.variancePaise.toString(),
          reviewStatus: row.reviewStatus,
        };
      }),
    ),
});

const replenishments = router({
  get: read
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getReplenishment(s, input.id))),
  request: read
    .input(z.object({ floatId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({ id: (await requestReplenishment(s, input.floatId)).id })),
    ),
  receive: record
    .input(z.object({ id }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({ label: (await receiveReplenishment(s, input.id)).label })),
    ),
});

const settings = router({
  get: settingsRead.query(({ ctx }) =>
    ctx.scope(async (s) => {
      const row = await getSettings(s);
      return {
        voucherLimitPaise: row.voucherLimitPaise.toString(),
        varianceReviewPaise: row.varianceReviewPaise.toString(),
        duplicateNeedsApproval: row.duplicateNeedsApproval,
        backdateLimitDays: row.backdateLimitDays,
        cashLimit: row.cashLimit
          ? {
              limitPaise: row.cashLimit.limitPaise.toString(),
              verified: row.cashLimit.verified,
            }
          : null,
      };
    }),
  ),
  propose: settingsManage
    .input(
      z.object({
        voucherLimitPaise: paise,
        varianceReviewPaise: paise,
        duplicateNeedsApproval: z.boolean(),
        backdateLimitDays: z.number().int().min(0).max(365),
        reason: z.string().max(300),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeSettings(s, input))),
});

const exporter = router({
  register: exporting
    .input(registerInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => exportRegister(s, input))),
  cashBook: exporting
    .input(registerInput.extend({ floatId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => exportCashBook(s, input))),
});

export const pettyCash = router({
  home,
  floats,
  changes,
  handovers,
  vouchers,
  days,
  replenishments,
  settings,
  export: exporter,
});
