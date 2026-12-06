import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  calendarEntities,
  calendarToday,
  challanObligation,
  completeProofUpload,
  confirmChallan,
  downloadFile,
  downloadRegister,
  generateFile,
  getCalendar,
  getFiling,
  listChallans,
  listLayouts,
  listRegisterFiles,
  listRegisterTemplates,
  openObligation,
  prepareFiling,
  previewFiling,
  recordChallan,
  rejectChallan,
  requestProofUpload,
  requestRegister,
  saveLayout,
  saveRegisterTemplate,
  saveSettings,
  settingsOverview,
  setEntityOwner,
  setObligationOwner,
  withdrawChallan,
  FileCheckError,
  CONSULTANT_QUESTIONS,
  OBLIGATION_KINDS,
  REGISTER_KINDS,
} from '@solarhr/module-statutory';
import { permissionProcedure, router } from '../trpc';

/*
 * Statutory filings and the compliance calendar (WP-36). Every procedure goes through the module's
 * services, which apply permission and scope; this file validates the shape of the input. Files are
 * never sent through here: a procedure that makes one answers with a short-lived signed link, and a
 * file that fails its check is refused with the problems (never the file).
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-\d{2}-01$/);
const text = (max: number) => z.string().max(max);
const state = z.string().regex(/^[A-Z]{2}$/);
const kind = z.enum(OBLIGATION_KINDS as [string, ...string[]]);
const owner = z.object({ type: z.enum(['role', 'user']), ref: text(64) });

const calendarRead = permissionProcedure('statutory.calendar.read');
const filingRead = permissionProcedure('statutory.filing.read');
const filingPrepare = permissionProcedure('statutory.filing.prepare');
const filingGenerate = permissionProcedure('statutory.filing.generate');
const filingDownload = permissionProcedure('statutory.filing.download');
const challanRecord = permissionProcedure('statutory.challan.record');
const challanConfirm = permissionProcedure('statutory.challan.confirm');
const registerRead = permissionProcedure('statutory.register.read');
const settingsManage = permissionProcedure('statutory.settings.manage');

const obligationKey = z.object({ obligationId: id });

/** A file that fails its check is refused with the list of problems; the file itself is never returned. */
async function checked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FileCheckError)
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'errors.statutory.fileInvalid',
        cause: error,
      });
    throw error;
  }
}

const calendar = router({
  get: calendarRead
    .input(
      z.object({
        legalEntityId: id.optional(),
        fromMonth: month.optional(),
        months: z.number().int().min(1).max(24).optional(),
      }),
    )
    .query(({ ctx, input }) => ctx.scope((s) => getCalendar(s, input))),
  entities: calendarRead.query(({ ctx }) => ctx.scope((s) => calendarEntities(s))),
  today: calendarRead.query(({ ctx }) => ctx.scope((s) => calendarToday(s))),
});

const obligation = router({
  open: filingRead
    .input(
      z.object({
        legalEntityId: id,
        kind,
        stateCode: state.nullable(),
        periodFrom: month,
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => openObligation(s, { ...input, kind: input.kind as never })),
    ),
});

const filing = router({
  get: filingRead
    .input(obligationKey)
    .query(({ ctx, input }) => ctx.scope((s) => getFiling(s, input))),
  preview: filingPrepare
    .input(obligationKey)
    .query(({ ctx, input }) => ctx.scope((s) => previewFiling(s, input))),
  prepare: filingPrepare
    .input(obligationKey)
    .mutation(({ ctx, input }) => ctx.scope((s) => prepareFiling(s, input))),
  generate: filingGenerate
    .input(z.object({ obligationId: id, layoutId: id.optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => generateFile(s, input))),
  download: filingDownload
    .input(z.object({ fileId: id }))
    .mutation(({ ctx, input }) => checked(() => ctx.scope((s) => downloadFile(s, input)))),
});

const challan = router({
  list: filingRead
    .input(obligationKey)
    .query(({ ctx, input }) => ctx.scope((s) => listChallans(s, input))),
  locate: filingRead
    .input(z.object({ challanId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => challanObligation(s, input))),
  record: challanRecord
    .input(
      z.object({
        obligationId: id,
        kind: z.enum(['filed', 'paid']),
        eventDate: date,
        referenceNo: text(40),
        amount: z
          .string()
          .regex(/^\d{1,15}$/)
          .optional(),
        bankReference: text(40).optional(),
        differenceReason: text(300).optional(),
        proofDocumentId: id.optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => recordChallan(s, input))),
  withdraw: challanRecord
    .input(z.object({ challanId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawChallan(s, input))),
  confirm: challanConfirm
    .input(z.object({ challanId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => confirmChallan(s, input))),
  reject: challanConfirm
    .input(z.object({ challanId: id, comment: text(300).min(3) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => rejectChallan(s, input))),
});

const proof = router({
  request: challanRecord
    .input(
      z.object({
        obligationId: id,
        fileName: text(200).min(1),
        mediaType: text(100),
        sizeBytes: z
          .number()
          .int()
          .min(1)
          .max(25 * 1024 * 1024),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => requestProofUpload(s, input))),
  complete: challanRecord
    .input(z.object({ intentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => completeProofUpload(s, input))),
});

const registers = router({
  templates: registerRead.query(({ ctx }) => ctx.scope((s) => listRegisterTemplates(s))),
  list: registerRead
    .input(z.object({ legalEntityId: id, month: month.optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => listRegisterFiles(s, input))),
  request: registerRead
    .input(
      z.object({
        legalEntityId: id,
        month,
        kind: z.enum(REGISTER_KINDS),
        format: z.enum(['xlsx', 'pdf']),
        templateId: id.optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => requestRegister(s, input))),
  download: registerRead
    .input(z.object({ fileId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadRegister(s, input))),
});

const settings = router({
  get: calendarRead.query(({ ctx }) =>
    ctx.scope(async (s) => ({ ...(await settingsOverview(s)), questions: CONSULTANT_QUESTIONS })),
  ),
  save: settingsManage
    .input(
      z.object({
        leadDays: z.array(z.number().int().min(1).max(60)).max(8),
        dueSoonDays: z.number().int().min(0).max(60),
        fallbackRoleKey: text(64),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveSettings(s, input))),
  setEntityOwner: settingsManage
    .input(z.object({ legalEntityId: id, kind: kind.nullable(), owner: owner.nullable() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => setEntityOwner(s, { ...input, kind: input.kind as never })),
    ),
  setObligationOwner: settingsManage
    .input(z.object({ obligationId: id, owner: owner.nullable() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => setObligationOwner(s, input))),
  layouts: filingRead.query(({ ctx }) => ctx.scope((s) => listLayouts(s))),
  saveLayout: settingsManage
    .input(
      z.object({
        key: text(40),
        name: text(80),
        stateCode: state.nullable(),
        effectiveFrom: date,
        definition: z.unknown(),
        verified: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveLayout(s, input))),
  saveRegisterTemplate: settingsManage
    .input(
      z.object({
        key: text(40),
        name: text(80),
        stateCode: state.nullable(),
        effectiveFrom: date,
        definition: z.unknown(),
        verified: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveRegisterTemplate(s, input))),
});

export const statutory = router({
  calendar,
  obligation,
  filing,
  challan,
  proof,
  registers,
  settings,
});
