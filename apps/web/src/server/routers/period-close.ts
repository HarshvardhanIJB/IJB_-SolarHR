import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  closedDays,
  computePeriodOvertime,
  convertRemainingAbsences,
  lineOverview,
  listAdjustments,
  listCloseRequests,
  listCycleSettings,
  listOvertime,
  myTeam,
  overtimeStatus,
  overtimeRegister,
  overtimeUncounted,
  verifyOvertimeRegister,
  payableDays,
  periodCloseToday,
  periodEntities,
  personDays,
  preCloseChecks,
  prepareClose,
  previewPayableDays,
  recentPeriods,
  requestLateLossOfPay,
  requestReopen,
  saveCycleSettings,
  sendBack,
  setPeriodCloseClockOverride,
  signOff,
  snapshotVersions,
  startVerification,
  periodCloseNow,
} from '@solarhr/module-period-close';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Verification and period close (WP-21). Every procedure goes through the module's services, which
 * apply permission and scope; this file validates the shape of the input and picks the clock.
 * Browser tests may point CLOSE_TEST_CLOCK_FILE at a file holding an instant (ignored in
 * production), so the story can be told on fixed days.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function readTestClock(): Date {
  const file = process.env.CLOSE_TEST_CLOCK_FILE;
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
if (process.env.CLOSE_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setPeriodCloseClockOverride(readTestClock);
}
const serverNow = (): Date => periodCloseNow();

const overtimeRead = permissionProcedure('period.overtime.read');
const periodRead = permissionProcedure('period.period.read');
const prepare = permissionProcedure('period.close.prepare');
const snapshotRead = permissionProcedure('period.snapshot.read');

const periods = router({
  recent: authedProcedure
    .input(z.object({ monthsBack: z.number().int().min(1).max(24).optional() }).default({}))
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        recentPeriods(s, input.monthsBack ? { monthsBack: input.monthsBack } : {}, {
          now: serverNow(),
        }),
      ),
    ),
  entities: periodRead.query(({ ctx }) => ctx.scope((s) => periodEntities(s))),
  start: prepare
    .input(z.object({ periodId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => startVerification(s, input, { now: serverNow() })),
    ),
});

const team = router({
  get: permissionProcedure('period.verify.team')
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => myTeam(s, input, { now: serverNow() }))),
  days: authedProcedure
    .input(z.object({ periodId: id, personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => personDays(s, input, { now: serverNow() }))),
  signOff: authedProcedure
    .input(
      z.object({
        periodId: id,
        groupKey: z.string().max(40).optional(),
        reason: z.string().max(600).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => signOff(s, input, { now: serverNow() }))),
  sendBack: authedProcedure
    .input(
      z.object({
        periodId: id,
        personId: id,
        note: z.string().max(600),
        workDate: date.optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => sendBack(s, input, { now: serverNow() }))),
});

const line = router({
  get: authedProcedure
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => lineOverview(s, input, { now: serverNow() }))),
});

const checks = router({
  get: periodRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => preCloseChecks(s, input, { now: serverNow() }))),
  convertAbsences: prepare
    .input(z.object({ periodId: id, reason: z.string().max(600) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => convertRemainingAbsences(s, input, { now: serverNow() })),
    ),
});

const close = router({
  prepare: prepare
    .input(z.object({ periodId: id, note: z.string().max(600).optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => prepareClose(s, input, { now: serverNow() }))),
  reopen: permissionProcedure('period.close.reopen')
    .input(z.object({ periodId: id, reason: z.string().max(600) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestReopen(s, input, { now: serverNow() }))),
  requests: periodRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listCloseRequests(s, input))),
});

const register = router({
  get: snapshotRead
    .input(z.object({ periodId: id, version: z.number().int().min(1).optional() }))
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        payableDays(s, {
          periodId: input.periodId,
          ...(input.version ? { version: input.version } : {}),
        }),
      ),
    ),
  preview: snapshotRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) =>
      ctx.scope((s) => previewPayableDays(s, input, { now: serverNow() })),
    ),
  versions: snapshotRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => snapshotVersions(s, input))),
});

const settings = router({
  list: permissionProcedure('period.cycle.read').query(({ ctx }) =>
    ctx.scope((s) => listCycleSettings(s)),
  ),
  save: permissionProcedure('period.cycle.manage')
    .input(
      z.object({
        legalEntityId: id,
        effectiveFrom: date,
        startDay: z.number().int().min(1).max(28),
        cutOffDays: z.number().int().min(0).max(60),
        reminderDays: z.array(z.number().int().min(0).max(60)).max(8),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveCycleSettings(s, input))),
});

const overtime = router({
  list: overtimeRead
    .input(
      z
        .object({
          periodId: id.optional(),
          personId: id.optional(),
          status: z.array(z.enum(['pending', 'approved', 'rejected', 'withdrawn'])).optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listOvertime(s, input))),
  /** Approved extra work for days now past that gave nothing, with why. */
  uncounted: permissionProcedure('period.overtime.compute')
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => overtimeUncounted(s, input, { now: serverNow() }))),
  status: overtimeRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => overtimeStatus(s, input))),
  /** The overtime register, and HR's verification of it. */
  register: overtimeRead
    .input(z.object({ periodId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => overtimeRegister(s, input, { now: serverNow() }))),
  verifyRegister: permissionProcedure('period.overtime.verify')
    .input(z.object({ periodId: id, hash: z.string().length(64) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => verifyOvertimeRegister(s, input, { now: serverNow() })),
    ),
  compute: permissionProcedure('period.overtime.compute')
    .input(z.object({ periodId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => computePeriodOvertime(s, input, { now: serverNow() })),
    ),
});

const adjustments = router({
  list: permissionProcedure('period.adjustment.read')
    .input(z.object({ periodId: id.optional(), personId: id.optional() }).default({}))
    .query(({ ctx, input }) => ctx.scope((s) => listAdjustments(s, input))),
  request: permissionProcedure('period.adjustment.request')
    .input(
      z.object({
        personId: id,
        workDate: date,
        milliDays: z.union([z.literal(500), z.literal(1000)]),
        reason: z.string().max(600),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestLateLossOfPay(s, input, { now: serverNow() })),
    ),
});

const closed = router({
  days: permissionProcedure('attendance.record.read')
    .input(z.object({ personIds: z.array(id).max(200), from: date, to: date }))
    .query(({ ctx, input }) => ctx.scope((s) => closedDays(s, input))),
});

export const periodClose = router({
  /** The organisation's date as the server sees it (also the fixed clock of browser tests). */
  clock: overtimeRead.query(({ ctx }) =>
    ctx.scope(async (s) => ({ today: await periodCloseToday(s, serverNow()) })),
  ),
  periods,
  team,
  line,
  checks,
  close,
  register,
  settings,
  overtime,
  adjustments,
  closed,
});
