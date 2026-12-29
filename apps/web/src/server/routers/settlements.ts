import { TRPCError } from '@trpc/server';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { hasPermission } from '@solarhr/core';
import {
  addRecovery,
  approveBonusRun,
  approveSettlement,
  bonusLimits,
  bonusRunOptions,
  cancelBonusRun,
  cancelSettlement,
  chooseOvertime,
  settleOwedByAdjustment,
  owedFigure,
  computeAccrual,
  computeBonusRun,
  createBonusRun,
  downloadStatement,
  fullStatement,
  fullStatementOffered,
  exportBonusRegister,
  getBonusRun,
  getSettlement,
  getSettlementFigures,
  gratuityOverview,
  listAccruals,
  listBonusRuns,
  listSettlements,
  myStatements,
  recomputeSettlement,
  recordLateRecovery,
  recordRecovery,
  removeRecovery,
  reopenSettlement,
  requestStatement,
  sendBackBonusRun,
  sendBackSettlement,
  waiveNoticeDays,
  sendBonusRun,
  sendForVerification,
  setHold,
  settlementCandidates,
  settlementsToday,
  startSettlement,
  updateBonusRun,
  verifySettlement,
  RECOVERY_TYPES,
  SETTLEMENT_STATUSES,
  setSettlementsClockOverride,
} from '@solarhr/module-settlements';
import { SEPARATION_REASONS } from '@solarhr/payroll';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Full and final settlement, statutory bonus and gratuity (WP-37). Every procedure goes through the
 * module's services, which apply permission and scope; this file validates the shape of the input
 * and turns amounts (bigint paise) into text for the wire. Browser tests may point
 * PAYROLL_TEST_CLOCK_FILE at a file holding an instant (the payroll story's own clock, ignored in
 * production), so "today" and the deadlines are those of the story.
 */

function readTestClock(): Date {
  const file = process.env.PAYROLL_TEST_CLOCK_FILE;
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
if (process.env.PAYROLL_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setSettlementsClockOverride(readTestClock);
}

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-\d{2}-01$/);
const text = (max: number) => z.string().max(max);

/** Amounts leave as text (paise); nothing else changes shape. */
const wire = <T>(value: T): unknown =>
  JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

const read = permissionProcedure('settlements.settlement.read');
const figures = permissionProcedure('settlements.settlement.figures');
const open = permissionProcedure('settlements.settlement.open');
const prepare = permissionProcedure('settlements.settlement.prepare');
const verify = permissionProcedure('settlements.settlement.verify');
const approve = permissionProcedure('settlements.settlement.approve');
const bonusRead = permissionProcedure('settlements.bonus.read');
const bonusPrepare = permissionProcedure('settlements.bonus.prepare');
const bonusApprove = permissionProcedure('settlements.bonus.approve');
const gratuityRead = permissionProcedure('settlements.gratuity.read');
const gratuityAccrue = permissionProcedure('settlements.gratuity.accrue');

const key = z.object({ id });

/** A procedure any one of the permissions opens (the service checks which one applies). */
const anyOf = (...permissions: string[]) =>
  authedProcedure.meta({ permissions }).use(({ ctx, next }) => {
    if (!permissions.some((p) => hasPermission(ctx.actor, p)))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    return next();
  });
const sendBackProcedure = anyOf('settlements.settlement.verify', 'settlements.settlement.approve');
const statementProcedure = anyOf('settlements.statement.own', 'settlements.settlement.figures');

const settlement = router({
  today: read.query(({ ctx }) => ctx.scope((s) => settlementsToday(s))),
  list: read
    .input(z.object({ status: z.enum([...SETTLEMENT_STATUSES, 'open']).optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => listSettlements(s, input))),
  get: read.input(key).query(({ ctx, input }) => ctx.scope((s) => getSettlement(s, input))),
  figures: figures
    .input(z.object({ id, reason: text(200).min(3) }))
    .query(async ({ ctx, input }) => wire(await ctx.scope((s) => getSettlementFigures(s, input)))),
  candidates: open
    .input(z.object({ asOf: date }))
    .query(({ ctx, input }) => ctx.scope((s) => settlementCandidates(s, input))),
  start: open
    .input(
      z.object({
        personId: id,
        lastWorkingDay: date,
        reason: z.enum(SEPARATION_REASONS),
        noticeServedDays: z.number().int().min(0).max(365),
        noticeRequiredDays: z.number().int().min(0).max(365).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const row = await ctx.scope((s) => startSettlement(s, input));
      return { id: row.id };
    }),
  recompute: prepare.input(key).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => recomputeSettlement(s, input));
    return { ok: true };
  }),
  chooseOvertime: prepare
    .input(z.object({ id, choice: z.enum(['close_first', 'settle_now']) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => chooseOvertime(s, input));
      return { ok: true };
    }),
  addRecovery: prepare
    .input(
      z.object({
        id,
        label: text(80).min(2),
        amount: z.string().regex(/^\d{1,12}$/),
        type: z.enum(RECOVERY_TYPES),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) =>
        addRecovery(s, {
          id: input.id,
          label: input.label,
          amountPaise: BigInt(input.amount),
          type: input.type,
        }),
      );
      return { ok: true };
    }),
  removeRecovery: prepare
    .input(z.object({ id, recoveryId: id }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => removeRecovery(s, input));
      return { ok: true };
    }),
  hold: prepare
    .input(z.object({ id, onHold: z.boolean(), reason: text(200).optional() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setHold(s, input));
      return { ok: true };
    }),
  cancel: prepare.input(z.object({ id, reason: text(200) })).mutation(async ({ ctx, input }) => {
    const row = await ctx.scope((s) => cancelSettlement(s, input));
    return { ok: true, employment: row.employment };
  }),
  send: prepare.input(key).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => sendForVerification(s, input));
    return { ok: true };
  }),
  verify: verify
    .input(z.object({ id, comment: text(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => verifySettlement(s, input));
      return { ok: true };
    }),
  owedFigure: approve
    .input(z.object({ id, owedId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => owedFigure(s, input))),
  settleOwed: approve
    .input(z.object({ id, owedId: id, note: text(200).min(3), reference: text(100).min(3) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => settleOwedByAdjustment(s, input));
      return { ok: true };
    }),
  approve: approve
    .input(
      z.object({
        id,
        comment: text(500).optional(),
        recoverNoticeDays: z.number().int().positive().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => approveSettlement(s, input));
      return { ok: true };
    }),
  waiveNotice: approve
    .input(z.object({ id, reason: text(300).min(5) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => waiveNoticeDays(s, input));
      return { ok: true };
    }),
  sendBack: sendBackProcedure
    .input(z.object({ id, comment: text(500).min(3) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => sendBackSettlement(s, input));
      return { ok: true };
    }),
  recordRecovery: prepare
    .input(z.object({ id, receivedOn: date, reference: text(60) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => recordRecovery(s, input));
      return { ok: true };
    }),
  recordLateRecovery: prepare.input(key).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => recordLateRecovery(s, input));
    return { ok: true };
  }),
  reopen: prepare
    .input(z.object({ id, reason: text(200).min(3) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => reopenSettlement(s, input));
      return { ok: true };
    }),
  requestStatement: figures.input(key).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => requestStatement(s, input));
    return { ok: true };
  }),
});

const statement = router({
  mine: statementProcedure.query(({ ctx }) => ctx.scope((s) => myStatements(s))),
  download: statementProcedure
    .input(z.object({ id, reason: text(200).optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadStatement(s, input))),
  fullCopyOffered: statementProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => fullStatementOffered(s, input))),
  /** The statement with identifiers in full, as a page to print: drawn now, stored nowhere. */
  fullCopy: statementProcedure
    .input(z.object({ id, reason: text(200).optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => fullStatement(s, input))),
});

const bonus = router({
  list: bonusRead.query(({ ctx }) => ctx.scope((s) => listBonusRuns(s))),
  get: bonusRead
    .input(z.object({ runId: id, reveal: z.object({ reason: text(200).min(3) }).optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => getBonusRun(s, input))),
  exportRegister: bonusRead
    .input(z.object({ runId: id, reason: text(200).min(3) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => exportBonusRegister(s, input))),
  limits: bonusRead
    .input(z.object({ yearTo: date }))
    .query(({ ctx, input }) => ctx.scope((s) => bonusLimits(s, input))),
  options: bonusPrepare.query(({ ctx }) => ctx.scope((s) => bonusRunOptions(s))),
  create: bonusPrepare
    .input(
      z.object({
        legalEntityId: id,
        yearOf: date,
        ratePercent: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/),
        exGratia: z.boolean(),
        payMonth: month,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const run = await ctx.scope((s) => createBonusRun(s, input));
      return { id: run.id };
    }),
  update: bonusPrepare
    .input(
      z.object({
        runId: id,
        ratePercent: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/),
        exGratia: z.boolean(),
        payMonth: month,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => updateBonusRun(s, input));
      return { ok: true };
    }),
  compute: bonusPrepare.input(z.object({ runId: id })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => computeBonusRun(s, input));
    return { ok: true };
  }),
  send: bonusPrepare.input(z.object({ runId: id })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => sendBonusRun(s, input));
    return { ok: true };
  }),
  approve: bonusApprove
    .input(z.object({ runId: id, comment: text(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => approveBonusRun(s, input));
      return { ok: true };
    }),
  sendBack: bonusApprove
    .input(z.object({ runId: id, comment: text(500).min(3) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => sendBackBonusRun(s, input));
      return { ok: true };
    }),
  cancel: bonusPrepare.input(z.object({ runId: id })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => cancelBonusRun(s, input));
    return { ok: true };
  }),
});

const gratuity = router({
  overview: gratuityRead
    .input(
      z.object({
        asOf: date.optional(),
        legalEntityId: id.optional(),
        reveal: z.object({ reason: text(200).min(3) }).optional(),
      }),
    )
    .query(({ ctx, input }) => ctx.scope((s) => gratuityOverview(s, input))),
  accruals: gratuityRead.query(({ ctx }) => ctx.scope((s) => listAccruals(s))),
  accrue: gratuityAccrue
    .input(
      z.object({
        legalEntityId: id,
        month,
        correction: z.object({ reason: text(200).min(3) }).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => computeAccrual(s, input))),
});

export const settlements = router({ settlement, statement, bonus, gratuity });
