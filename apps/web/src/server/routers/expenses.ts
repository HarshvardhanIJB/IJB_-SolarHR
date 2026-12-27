import { readFileSync } from 'node:fs';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasPermission } from '@solarhr/core';
import {
  DIMENSION_KINDS,
  SEPARATE_MODES,
  addBill,
  askReaderOn,
  billFileDownload,
  billPhotoDownload,
  completeBillPhoto,
  discardBillPhoto,
  pendingPhotos,
  readerAvailability,
  readerSettings,
  requestBillPhoto,
  setCoordinateRetention,
  setDuplicateReason,
  stopReading,
  switchReaderOff,
  checkClaim,
  chooseRoute,
  completeBillUpload,
  storedUpload,
  createClaim,
  decideLine,
  describeLimits,
  exportTally,
  expensesNow,
  finishVerification,
  getClaim,
  listClaims,
  listDimensions,
  listMappings,
  listMyClaims,
  orgToday,
  paySeparately,
  payableClaims,
  raisablePeople,
  recordOriginals,
  rejectClaim,
  removeBill,
  requestBillUpload,
  requestVoucher,
  saveDimension,
  saveMapping,
  sendClaimBack,
  setExpensesClockOverride,
  spendReport,
  submitClaim,
  updateBill,
  updateClaimDetails,
  verifyQueue,
  voucherDownload,
  voucherStatus,
  withdrawClaim,
  CLAIM_STATUSES,
  POLICY_PACK,
} from '@solarhr/module-expenses';
import { positionInput } from '../position-input';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Expense claims and reimbursement (WP-40). Every procedure goes through the module's services,
 * which apply permission and scope; this file validates the shape of the input and picks the clock.
 * Amounts that travel in are text paise; amounts that come out are text paise too (no float ever).
 * Browser tests may point EXPENSES_TEST_CLOCK_FILE at a file holding an instant (ignored in
 * production), so the story can be told on fixed days.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paise = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform((v) => BigInt(v));
const optionalPaise = paise.nullish();
const text = (max: number) => z.string().max(max);
const optionalText = (max: number) => z.string().max(max).nullish();

function readTestClock(): Date {
  const file = process.env.EXPENSES_TEST_CLOCK_FILE;
  if (file) {
    try {
      const at = new Date(readFileSync(file, 'utf8').trim());
      if (!Number.isNaN(at.getTime())) return at;
    } catch {
      // No fixed time: the real clock applies.
    }
  }
  return new Date();
}
if (process.env.EXPENSES_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setExpensesClockOverride(readTestClock);
}

const anyOf = (...permissions: string[]) =>
  authedProcedure.meta({ permissions }).use(({ ctx, next }) => {
    if (!permissions.some((p) => hasPermission(ctx.actor, p)))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    return next();
  });

const create = permissionProcedure('expenses.claim.create');
const read = anyOf('expenses.claim.create', 'expenses.claim.read');
const raise = permissionProcedure('expenses.claim.raise');
const verify = permissionProcedure('expenses.claim.verify');
const pay = permissionProcedure('expenses.claim.pay');
const originals = permissionProcedure('expenses.originals.record');
const spend = permissionProcedure('expenses.spend.read');
const settingsRead = anyOf('expenses.settings.read', 'expenses.claim.create');
const settingsManage = permissionProcedure('expenses.settings.manage');
const tally = permissionProcedure('expenses.export.tally');
const readerManage = permissionProcedure('expenses.reader.manage');
/** The people the Expenses entry of the navigation is for: they verify, pay or see spend. */
const staffRead = anyOf('expenses.claim.verify', 'expenses.claim.pay', 'expenses.spend.read');

const billInput = z.object({
  billDate: date,
  categoryCode: z.string().min(2).max(32),
  vendor: text(120),
  billNumber: optionalText(60),
  description: text(300),
  amountPaise: paise,
  projectCode: optionalText(32),
  costCentreCode: optionalText(32),
  gstin: optionalText(15),
  taxableValuePaise: optionalPaise,
  cgstPaise: optionalPaise,
  sgstPaise: optionalPaise,
  igstPaise: optionalPaise,
  cessPaise: optionalPaise,
});

const billFile = z.object({
  fileName: z.string().min(1).max(200),
  mediaType: z.string().min(3).max(100),
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(20 * 1024 * 1024),
});

/** Bills that start from a photo (row 41): upload, read when switched on, then confirm. */
const photos = router({
  /** Whether a new bill's photo will be read for the person. */
  reading: create.query(({ ctx }) =>
    ctx.scope(async (s) => ({ available: await readerAvailability(s.tx, s.actor.orgId) })),
  ),
  request: create
    .input(billFile.extend({ claimId: id }))
    .mutation(({ ctx, input: { claimId, ...file } }) =>
      ctx.scope((s) => requestBillPhoto(s, claimId, file)),
    ),
  complete: create
    .input(z.object({ claimId: id, billId: id, intentId: id, position: positionInput }))
    .mutation(async ({ ctx, input }) =>
      storedUpload(await ctx.scope((s) => completeBillPhoto(s, input))),
    ),
  pending: create
    .input(z.object({ claimId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => pendingPhotos(s, input.claimId))),
  stopReading: create
    .input(z.object({ captureId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => stopReading(s, input.captureId))),
  discard: create
    .input(z.object({ captureId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => discardBillPhoto(s, input.captureId).then(() => ({ ok: true as const }))),
    ),
  download: create.input(z.object({ captureId: id })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const link = await billPhotoDownload(s, input.captureId);
      return { url: link.url, fileName: link.fileName };
    }),
  ),
});

/** The company's switch for reading bill photos, and how long their places are kept. */
const reader = router({
  settings: settingsRead.query(({ ctx }) => ctx.scope((s) => readerSettings(s))),
  askOn: readerManage.mutation(({ ctx }) => ctx.scope((s) => askReaderOn(s))),
  off: readerManage.mutation(({ ctx }) => ctx.scope((s) => switchReaderOff(s))),
  retention: readerManage
    .input(z.object({ days: z.number().int().min(30).max(3650).nullable() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => setCoordinateRetention(s, input.days).then(() => ({ ok: true as const }))),
    ),
});

const claims = router({
  today: read.query(({ ctx }) =>
    ctx.scope(async (s) => ({ today: await orgToday(s, expensesNow()) })),
  ),
  mine: create.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      today: await orgToday(s, expensesNow()),
      claims: await listMyClaims(s),
    })),
  ),
  list: permissionProcedure('expenses.claim.read')
    .input(
      z
        .object({
          status: z.array(z.enum(CLAIM_STATUSES)).max(8).optional(),
          personId: id.optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => ({
        today: await orgToday(s, expensesNow()),
        claims: await listClaims(s, { status: input?.status, personId: input?.personId }),
      })),
    ),
  get: read.input(z.object({ id })).query(({ ctx, input }) =>
    ctx.scope(async (s) => ({
      today: await orgToday(s, expensesNow()),
      ...(await getClaim(s, input.id, expensesNow())),
    })),
  ),
  create: create
    .input(
      z.object({
        kind: z.enum(['regular', 'emergency']).optional(),
        purpose: text(200),
        emergencyNote: optionalText(600),
        personId: id.optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => createClaim(s, input).then((c) => ({ id: c.id }))),
    ),
  update: create
    .input(z.object({ id, purpose: text(200), emergencyNote: optionalText(600) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        updateClaimDetails(s, input.id, {
          purpose: input.purpose,
          emergencyNote: input.emergencyNote,
        }).then((c) => ({ id: c.id })),
      ),
    ),
  check: create.input(z.object({ id })).query(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const c = await checkClaim(s, input.id);
      return { ...c, total: c.total.toString() };
    }),
  ),
  submit: create.input(z.object({ id })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const done = await submitClaim(s, input.id, { now: expensesNow() });
      return { id: done.claim.id, serial: done.claim.serial, status: done.claim.status };
    }),
  ),
  withdraw: create
    .input(z.object({ id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => withdrawClaim(s, input.id).then((c) => ({ id: c.id, status: c.status }))),
    ),
  limits: create
    .input(z.object({ claimId: id, categoryCode: z.string().min(2).max(32), billDate: date }))
    .query(({ ctx, input }) =>
      ctx.scope((s) => describeLimits(s, input.claimId, input.categoryCode, input.billDate)),
    ),
  people: raise.query(({ ctx }) => ctx.scope((s) => raisablePeople(s))),
});

const bills = router({
  add: create
    .input(z.object({ claimId: id, bill: billInput.extend({ captureId: id.nullish() }) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => addBill(s, input.claimId, input.bill))),
  update: create
    .input(z.object({ billId: id, bill: billInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => updateBill(s, input.billId, input.bill))),
  remove: create
    .input(z.object({ billId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => removeBill(s, input.billId).then(() => ({ ok: true as const }))),
    ),
  duplicateReason: create
    .input(z.object({ billId: id, reason: text(300) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        setDuplicateReason(s, input.billId, input.reason).then(() => ({ ok: true as const })),
      ),
    ),
  upload: router({
    request: create
      .input(
        z.object({
          billId: id,
          fileName: z.string().min(1).max(200),
          mediaType: z.string().min(3).max(100),
          sizeBytes: z
            .number()
            .int()
            .positive()
            .max(20 * 1024 * 1024),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          requestBillUpload(s, input.billId, {
            fileName: input.fileName,
            mediaType: input.mediaType,
            sizeBytes: input.sizeBytes,
          }),
        ),
      ),
    complete: create
      .input(z.object({ billId: id, intentId: id, position: positionInput.optional() }))
      .mutation(async ({ ctx, input }) =>
        storedUpload(
          await ctx.scope((s) =>
            completeBillUpload(s, input.billId, input.intentId, {}, input.position),
          ),
        ),
      ),
  }),
  download: read.input(z.object({ billId: id })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const link = await billFileDownload(s, input.billId);
      return { url: link.url, fileName: link.fileName };
    }),
  ),
});

const verifyRouter = router({
  queue: verify.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      today: await orgToday(s, expensesNow()),
      claims: await verifyQueue(s),
    })),
  ),
  decide: verify
    .input(
      z.object({
        billId: id,
        decision: z.enum(['accept', 'reduce', 'reject']),
        amountPaise: optionalPaise,
        note: optionalText(300),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        decideLine(s, input.billId, {
          decision: input.decision,
          amountPaise: input.amountPaise ?? undefined,
          note: input.note,
        }),
      ),
    ),
  finish: verify.input(z.object({ claimId: id })).mutation(({ ctx, input }) =>
    ctx.scope((s) =>
      finishVerification(s, input.claimId, { now: expensesNow() }).then((c) => ({
        id: c.id,
        status: c.status,
      })),
    ),
  ),
  sendBack: verify.input(z.object({ claimId: id, comment: text(300) })).mutation(({ ctx, input }) =>
    ctx.scope((s) =>
      sendClaimBack(s, input.claimId, input.comment).then((c) => ({
        id: c.id,
        status: c.status,
      })),
    ),
  ),
  reject: verify
    .input(z.object({ claimId: id, comment: text(300) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        rejectClaim(s, input.claimId, input.comment).then((c) => ({ id: c.id, status: c.status })),
      ),
    ),
});

const payRouter = router({
  queue: pay.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      today: await orgToday(s, expensesNow()),
      claims: await payableClaims(s),
    })),
  ),
  route: pay
    .input(z.object({ claimId: id, route: z.enum(['salary', 'separate']) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        chooseRoute(s, input.claimId, input.route).then((c) => ({ id: c.id, route: c.route })),
      ),
    ),
  separate: pay
    .input(
      z.object({
        claimIds: z.array(id).min(1).max(200),
        paidOn: date,
        mode: z.enum(SEPARATE_MODES),
        reference: text(60),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => paySeparately(s, input, { now: expensesNow() })),
    ),
  originals: originals
    .input(z.object({ claimId: id, receivedOn: date }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        recordOriginals(s, input.claimId, { receivedOn: input.receivedOn }).then((c) => ({
          id: c.id,
          receivedOn: c.originalsReceivedOn,
        })),
      ),
    ),
});

const voucher = router({
  status: read
    .input(z.object({ claimId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => voucherStatus(s, input.claimId))),
  request: read
    .input(z.object({ claimId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestVoucher(s, input.claimId))),
  download: read.input(z.object({ claimId: id })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const link = await voucherDownload(s, input.claimId);
      return { url: link.url, fileName: link.fileName };
    }),
  ),
});

const spendRouter = router({
  report: spend
    .input(z.object({ from: date, to: date }))
    .query(({ ctx, input }) => ctx.scope((s) => spendReport(s, input))),
});

const tallyRouter = router({
  export: tally
    .input(z.object({ from: date, to: date, legalEntityId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => exportTally(s, input))),
});

const settings = router({
  overview: staffRead.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      today: await orgToday(s, expensesNow()),
      policyPack: POLICY_PACK,
      canManage: hasPermission(s.actor, 'expenses.settings.manage'),
    })),
  ),
  dimensions: router({
    list: settingsRead
      .input(
        z
          .object({
            kind: z.enum(DIMENSION_KINDS).optional(),
            on: date.optional(),
            activeOnly: z.boolean().optional(),
          })
          .optional(),
      )
      .query(({ ctx, input }) => ctx.scope((s) => listDimensions(s, input ?? {}))),
    save: settingsManage
      .input(
        z.object({
          id: id.optional(),
          kind: z.enum(DIMENSION_KINDS),
          code: z.string().max(32),
          name: z.string().max(80),
          effectiveFrom: date,
          effectiveTo: date.nullish(),
          sortOrder: z.number().int().min(0).max(1000).optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => saveDimension(s, input).then((r) => ({ id: r.id, code: r.code }))),
      ),
  }),
  mappings: router({
    list: settingsRead.query(({ ctx }) =>
      ctx.scope(async (s) =>
        (await listMappings(s)).map((m) => ({
          id: m.id,
          mappingKey: m.mappingKey,
          ledger: m.ledger,
          effectiveFrom: m.effectiveFrom,
          effectiveTo: m.effectiveTo,
        })),
      ),
    ),
    save: settingsManage
      .input(
        z.object({
          mappingKey: z.string().min(2).max(40),
          ledger: z.string().max(120),
          effectiveFrom: date,
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => saveMapping(s, input).then((m) => ({ id: m.id }))),
      ),
  }),
});

export const expenses = router({
  claims,
  photos,
  reader,
  bills,
  verify: verifyRouter,
  pay: payRouter,
  voucher,
  spend: spendRouter,
  tally: tallyRouter,
  settings,
});
