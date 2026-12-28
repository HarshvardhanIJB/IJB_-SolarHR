import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  addFormerEmployees,
  addOneOffPeople,
  approveRun,
  cancelRun,
  createPayGroup,
  createRun,
  excludePerson,
  formerEmployeeOptions,
  getPersonSheet,
  getRun,
  getVariance,
  includePerson,
  legalEntityOptions,
  liftHold,
  listAdjustmentTypes,
  listAdjustments,
  paidDaysFor,
  listHolds,
  listPayGroups,
  listRunPeople,
  listRuns,
  lockRun,
  markReviewed,
  overtimeComparisons,
  payrollRunNow,
  payGroupMembers,
  payrollRunToday,
  queueCompute,
  recordPayment,
  releasableHolds,
  requestAdjustment,
  requestHold,
  runChecks,
  runsForPeriod,
  saveAdjustmentType,
  savePayGroupSettings,
  selectRelease,
  sendBackRun,
  sendForVerification,
  setPayrollRunClockOverride,
  unselectRelease,
  updatePayGroup,
  verifyRun,
  withdrawAdjustment,
} from '@solarhr/module-payroll-run';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * The monthly payroll run (WP-33). Every procedure goes through the module's services, which apply
 * permission and scope; this file validates the shape of the input and picks the clock. Amounts that
 * travel in (an adjustment) are text paise inside mutations; no amount is ever part of a URL. Browser
 * tests may point PAYROLL_TEST_CLOCK_FILE at a file holding an instant (ignored in production).
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const text = (max: number) => z.string().max(max);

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
  setPayrollRunClockOverride(readTestClock);
}
const serverNow = (): Date => payrollRunNow();

const groupRead = permissionProcedure('payroll.group.read');
const groupManage = permissionProcedure('payroll.group.manage');
const runRead = permissionProcedure('payroll.run.read');
const prepare = permissionProcedure('payroll.run.prepare');
const verify = permissionProcedure('payroll.run.verify');
const resultRead = permissionProcedure('payroll.result.read');
const adjustmentRead = permissionProcedure('payroll.adjustment.read');
const adjustmentRequest = permissionProcedure('payroll.adjustment.request');
const holdRead = permissionProcedure('payroll.hold.read');
const holdRequest = permissionProcedure('payroll.hold.request');

const settingsInput = z.object({
  effectiveFrom: date,
  payDate: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('last_day') }),
    z.object({ kind: z.literal('day_of_month'), day: z.number().int().min(1).max(28) }),
    z.object({ kind: z.literal('days_after_end'), days: z.number().int().min(0).max(60) }),
  ]),
  attendanceRule: z.enum(['period_ending_in_month', 'period_starting_in_month']),
  narrowing: z
    .object({
      gradeCodes: z.array(text(20)).max(30).optional(),
      departmentIds: z.array(id).max(60).optional(),
    })
    .optional(),
});

const groups = router({
  list: groupRead.query(({ ctx }) => ctx.scope((s) => listPayGroups(s, { now: serverNow() }))),
  entities: groupRead.query(({ ctx }) => ctx.scope((s) => legalEntityOptions(s))),
  members: prepare
    .input(z.object({ payGroupId: id, asOf: date.optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => payGroupMembers(s, input, { now: serverNow() }))),
  create: groupManage
    .input(
      z.object({ legalEntityId: id, code: text(30), name: text(120), settings: settingsInput }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => createPayGroup(s, input))),
  saveSettings: groupManage
    .input(z.object({ payGroupId: id, settings: settingsInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => savePayGroupSettings(s, input))),
  update: groupManage
    .input(z.object({ payGroupId: id, name: text(120).optional(), active: z.boolean().optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => updatePayGroup(s, input))),
});

const runs = router({
  list: runRead
    .input(
      z.object({ payGroupId: id.optional(), includeCancelled: z.boolean().optional() }).default({}),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listRuns(s, input))),
  get: runRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getRun(s, input))),
  create: prepare
    .input(
      z.object({
        payGroupId: id,
        kind: z.enum(['regular', 'supplementary', 'off_cycle']),
        month: month.optional(),
        payDate: date.optional(),
        label: text(80).optional(),
        personIds: z.array(id).max(500).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        createRun(
          s,
          {
            payGroupId: input.payGroupId,
            kind: input.kind,
            ...(input.month ? { month: input.month } : {}),
            ...(input.payDate ? { payDate: input.payDate } : {}),
            ...(input.label ? { label: input.label } : {}),
            ...(input.personIds ? { personIds: input.personIds } : {}),
          },
          { now: serverNow() },
        ),
      ),
    ),
  forPeriod: runRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => runsForPeriod(s, input))),
  cancel: prepare
    .input(z.object({ runId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelRun(s, input))),
  compute: prepare
    .input(z.object({ runId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => queueCompute(s, input, { now: serverNow() }))),
  checks: runRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => runChecks(s, input))),
  people: runRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listRunPeople(s, input))),
  sheet: resultRead
    .input(z.object({ runId: id, personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getPersonSheet(s, input))),
  variance: resultRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getVariance(s, input))),
  exclude: prepare
    .input(z.object({ runId: id, personId: id, reason: text(300) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => excludePerson(s, input))),
  include: prepare
    .input(z.object({ runId: id, personId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => includePerson(s, input))),
  addOneOff: prepare
    .input(z.object({ runId: id, personIds: z.array(id).min(1).max(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => addOneOffPeople(s, input))),
  // WP-39: former employees a draft supplementary run can pay after exit, and adding them.
  formerOptions: prepare
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => formerEmployeeOptions(s, input))),
  addFormer: prepare
    .input(z.object({ runId: id, personIds: z.array(id).min(1).max(50) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => addFormerEmployees(s, input))),
});

const stages = router({
  send: prepare
    .input(z.object({ runId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => sendForVerification(s, input))),
  markReviewed: verify
    .input(
      z.object({ runId: id, personIds: z.array(id).min(1).max(500), note: text(300).optional() }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        markReviewed(s, {
          runId: input.runId,
          personIds: input.personIds,
          ...(input.note ? { note: input.note } : {}),
        }),
      ),
    ),
  verify: verify
    .input(z.object({ runId: id, comment: text(500).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        verifyRun(s, { runId: input.runId, ...(input.comment ? { comment: input.comment } : {}) }),
      ),
    ),
  approve: permissionProcedure('payroll.run.approve')
    .input(z.object({ runId: id, comment: text(500).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        approveRun(s, { runId: input.runId, ...(input.comment ? { comment: input.comment } : {}) }),
      ),
    ),
  sendBack: authedProcedure
    .input(z.object({ runId: id, comment: text(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => sendBackRun(s, input))),
  lock: permissionProcedure('payroll.run.lock')
    .input(z.object({ runId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => lockRun(s, input))),
  pay: permissionProcedure('payroll.run.pay')
    .input(z.object({ runId: id, paidOn: date, bankReference: text(60) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => recordPayment(s, input, { now: serverNow() }))),
});

const adjustments = router({
  types: adjustmentRead.query(({ ctx }) => ctx.scope((s) => listAdjustmentTypes(s))),
  saveType: permissionProcedure('payroll.catalogue.manage')
    .input(
      z.object({
        key: text(40),
        label: text(80),
        kind: z.enum(['earning', 'deduction', 'recovery']),
        category: text(40).nullable().optional(),
        taxable: z.boolean().optional(),
        recoveryType: text(40).nullable().optional(),
        cooperative: z.boolean().optional(),
        active: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveAdjustmentType(s, input))),
  list: adjustmentRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listAdjustments(s, input))),
  paidDays: adjustmentRequest
    .input(z.object({ runId: id, personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => paidDaysFor(s, input))),
  request: adjustmentRequest
    .input(
      z.object({
        runId: id,
        personId: id,
        typeId: id,
        amount: z.string().regex(/^\d{1,14}$/),
        reason: text(300),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => requestAdjustment(s, input))),
  withdraw: adjustmentRequest
    .input(z.object({ adjustmentId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawAdjustment(s, input.adjustmentId))),
});

const holds = router({
  list: holdRead
    .input(z.object({ runId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listHolds(s, input))),
  releasable: holdRead
    .input(z.object({ payGroupId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => releasableHolds(s, input))),
  request: holdRequest
    .input(z.object({ runId: id, personId: id, reason: text(300) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestHold(s, input))),
  lift: holdRequest
    .input(z.object({ holdId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => liftHold(s, input.holdId))),
  select: holdRequest
    .input(z.object({ runId: id, holdId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => selectRelease(s, input))),
  unselect: holdRequest
    .input(z.object({ runId: id, personId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => unselectRelease(s, input))),
});

export const payrollRun = router({
  /** The organisation's date as the server sees it (also the fixed clock of browser tests). */
  clock: runRead.query(({ ctx }) =>
    ctx.scope(async (s) => ({ today: await payrollRunToday(s, serverNow()) })),
  ),
  groups,
  runs,
  stages,
  adjustments,
  holds,
  /** For HR: overtime paid beside the statutory figure, for an attendance period. */
  overtimeComparison: resultRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => overtimeComparisons(s, input))),
});
