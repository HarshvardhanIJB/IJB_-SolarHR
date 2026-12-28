import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  grades,
  leaveTypes,
  legalEntities,
  locations,
  payrollAdjustmentTypes,
  people,
} from '@solarhr/db';
import { and, eq, isNull } from '@solarhr/db/orm';
import {
  applyForLeave,
  balancesFor,
  balancesOverview,
  cancelLeave,
  completeLeaveUpload,
  convertAbsenceToLossOfPay,
  createCalendar,
  extendLeave,
  getCalendar,
  holidaysOfPerson,
  leaveDocumentDownload,
  leaveNow,
  leaveTaken,
  leaveTypeHistory,
  listAdjustments,
  listCalendars,
  listLeaveDocuments,
  listLeaveRequests,
  listLeaveTypes,
  lossOfPay,
  lossOfPayRegister,
  orgToday,
  ownPerson,
  policyBook,
  previewLeave,
  readPolicyMatrix,
  requestAdjustment,
  requestEarlyEnd,
  requestLeaveUpload,
  reverseLossOfPay,
  runAccrual,
  runCompOffExpiry,
  saveHolidays,
  setLeaveClockOverride,
  startCalendarChange,
  statutoryShortfalls,
  submitCalendar,
  syncCompOffCredits,
  teamCalendar,
  trustedSession,
  whoIsOut,
  ledgerFor,
  endPosting,
  listAbsenceAlerts,
  listEncashments,
  listPostings,
  listTypeChanges,
  listYearEndWaiting,
  listYearEnds,
  listYearStarts,
  myEncashOptions,
  overrideLeave,
  overrideOptions,
  previewOverride,
  proposeLeaveYearStart,
  proposeYearEnd,
  readLeaveSettings,
  requestEncashment,
  saveLeaveSettings,
  saveOrSubmitLeaveType,
  savePosting,
  submitYearEnd,
  withdrawSentBackLeave,
  typeRulesSchema,
  visiblePeopleIds,
  HOLIDAY_KINDS,
  HOLIDAY_SCOPES,
  LEAVE_CATEGORIES,
  PORTIONS,
  LEAVE_REQUEST_STATUSES,
} from '@solarhr/module-leave';
import { registerLeavePayroll } from '@solarhr/module-leave-pay';
import { permissionProcedure, router } from '../trpc';

/*
 * Leave and holidays (WP-22). Every procedure goes through the module's services, which apply
 * permission and scope; this file validates the shape of the input and picks the clock. Browser tests
 * may point LEAVE_TEST_CLOCK_FILE at a file holding an instant (ignored in production), so the story
 * can be told on fixed days.
 */

// How days paid instead of taken are valued, and their line on a pay run.
registerLeavePayroll();

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const portion = z.enum(PORTIONS);
const status = z.enum(LEAVE_REQUEST_STATUSES);

function readTestClock(): Date {
  const file = process.env.LEAVE_TEST_CLOCK_FILE;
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
if (process.env.LEAVE_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setLeaveClockOverride(readTestClock);
}
const serverNow = (): Date => leaveNow();

const balanceRead = permissionProcedure('leave.balance.read');
const requestCreate = permissionProcedure('leave.request.create');
const requestRead = permissionProcedure('leave.request.read');
const holidayRead = permissionProcedure('leave.holiday.read');
const holidayManage = permissionProcedure('leave.holiday.manage');
const typeRead = permissionProcedure('leave.type.read');

const application = z.object({
  leaveTypeId: id,
  fromDate: date,
  toDate: date,
  startPortion: portion,
  endPortion: portion,
  reason: z.string().max(600),
  eventDate: date.nullish(),
  relation: z.string().max(60).nullish(),
  caseCode: z.string().max(20).nullish(),
  toldAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    .nullish(),
  toldNote: z.string().max(200).nullish(),
});

const me = router({
  balances: balanceRead.query(({ ctx }) =>
    ctx.scope(async (s) => {
      const today = await orgToday(s, serverNow());
      const { personId, fullName } = await ownPerson(s);
      return {
        today,
        personId,
        fullName,
        balances: await balancesFor(s, { personId, asOf: today }),
      };
    }),
  ),
  ledger: balanceRead.input(z.object({ leaveTypeId: id })).query(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const { personId } = await ownPerson(s);
      return ledgerFor(s, { personId, leaveTypeId: input.leaveTypeId });
    }),
  ),
  holidays: holidayRead
    .input(z.object({ year: z.number().int().min(2000).max(2100) }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const { personId } = await ownPerson(s);
        return holidaysOfPerson(s, { personId, year: input.year });
      }),
    ),
  preview: requestCreate
    .input(application.omit({ reason: true }).extend({ extendsRequestId: id.nullish() }))
    .query(({ ctx, input }) =>
      ctx.scope((s) => previewLeave(s, { ...input, reason: 'preview' }, { now: serverNow() })),
    ),
  submit: requestCreate
    .input(application.extend({ extendsRequestId: id.nullish() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => applyForLeave(s, input, { now: serverNow() }))),
  cancel: requestCreate
    .input(z.object({ requestId: id, reason: z.string().max(500).optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelLeave(s, input, { now: serverNow() }))),
  extend: requestCreate
    .input(
      z.object({
        requestId: id,
        toDate: date,
        endPortion: portion.optional(),
        reason: z.string().max(600),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => extendLeave(s, input, { now: serverNow() }))),
  earlyEnd: requestCreate
    .input(z.object({ requestId: id, cancelFrom: date, reason: z.string().max(600) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestEarlyEnd(s, input, { now: serverNow() })),
    ),
  encashOptions: permissionProcedure('leave.encashment.request').query(({ ctx }) =>
    ctx.scope((s) => myEncashOptions(s, { now: serverNow() })),
  ),
  encash: permissionProcedure('leave.encashment.request')
    .input(z.object({ leaveTypeId: id, milliDays: z.number().int() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestEncashment(s, input, { now: serverNow() })),
    ),
});

const overrideProcedure = permissionProcedure('leave.request.override');
const overrides = router({
  options: overrideProcedure.query(({ ctx }) => ctx.scope((s) => overrideOptions(s))),
  preview: overrideProcedure
    .input(application.omit({ reason: true }).extend({ personId: id }))
    .query(({ ctx, input }) =>
      ctx.scope((s) => previewOverride(s, { ...input, reason: 'preview' }, { now: serverNow() })),
    ),
  submit: overrideProcedure
    .input(application.extend({ personId: id, overrideReason: z.string().max(600) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => overrideLeave(s, input, { now: serverNow() }))),
});

const settingsManage = permissionProcedure('leave.settings.manage');
const settings = router({
  get: typeRead.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      ...(await readLeaveSettings(s)),
      today: await orgToday(s, serverNow()),
    })),
  ),
  save: settingsManage
    .input(
      z.object({
        absenceAlertDays: z.number().int().min(1).max(90).nullable().optional(),
        postingBackdateDays: z.number().int().min(0).max(365).nullable().optional(),
        compOffCreditDays: z.number().int().min(1).max(90).nullable().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveLeaveSettings(s, input))),
  yearStarts: typeRead.query(({ ctx }) => ctx.scope((s) => listYearStarts(s))),
  proposeYearStart: settingsManage
    .input(z.object({ startMonth: z.number().int().min(1).max(12), effectiveFrom: date }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => proposeLeaveYearStart(s, input, { now: serverNow() })),
    ),
  postings: balanceRead.query(({ ctx }) => ctx.scope((s) => listPostings(s, { now: serverNow() }))),
  savePosting: settingsManage
    .input(
      z.object({
        personId: id,
        siteLocationId: id,
        baseLocationId: id,
        fromDate: date,
        toDate: date.nullable(),
        reason: z.string().max(500).nullable().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => savePosting(s, input, { now: serverNow() }))),
  endPosting: settingsManage
    .input(z.object({ id, toDate: date }))
    .mutation(({ ctx, input }) => ctx.scope((s) => endPosting(s, input))),
  choices: settingsManage.query(({ ctx }) =>
    ctx.scope(async (s) => {
      const t = trustedSession(s);
      const places = await t.tx
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .where(and(eq(locations.orgId, s.actor.orgId), isNull(locations.closedOn)));
      const staff = await t.tx
        .select({ id: people.id, name: people.fullName })
        .from(people)
        .where(and(eq(people.orgId, s.actor.orgId), eq(people.active, true)))
        .orderBy(people.fullName);
      const seen = new Set(
        await visiblePeopleIds(
          s,
          staff.map((x) => x.id),
          'leave.balance.read',
        ),
      );
      return { locations: places, people: staff.filter((x) => seen.has(x.id)) };
    }),
  ),
});

const yearEnd = router({
  list: permissionProcedure('leave.year_end.read').query(({ ctx }) =>
    ctx.scope((s) => listYearEnds(s)),
  ),
  propose: permissionProcedure('leave.year_end.manage').mutation(({ ctx }) =>
    ctx.scope((s) => proposeYearEnd(s, { now: serverNow() })),
  ),
  waiting: permissionProcedure('leave.year_end.read').query(({ ctx }) =>
    ctx.scope((s) => listYearEndWaiting(s, { now: serverNow() })),
  ),
  submit: permissionProcedure('leave.year_end.manage')
    .input(z.object({ runId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => submitYearEnd(s, input.runId, { now: serverNow() })),
    ),
});

const encashments = router({
  list: permissionProcedure('leave.encashment.read').query(({ ctx }) =>
    ctx.scope((s) => listEncashments(s)),
  ),
});

const absences = router({
  list: permissionProcedure('leave.lop.read').query(({ ctx }) =>
    ctx.scope((s) => listAbsenceAlerts(s)),
  ),
});

const requests = router({
  list: requestRead
    .input(
      z
        .object({
          status: z.array(status).optional(),
          from: date.optional(),
          to: date.optional(),
          personId: id.optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        listLeaveRequests(s, {
          ...(input.status ? { status: input.status } : {}),
          ...(input.from ? { from: input.from } : {}),
          ...(input.to ? { to: input.to } : {}),
          ...(input.personId ? { personId: input.personId } : {}),
        }),
      ),
    ),
  // HR's way out for a request sent back and left there; its own person uses `me.cancel`.
  withdrawSentBack: permissionProcedure('leave.request.override')
    .input(z.object({ requestId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => withdrawSentBackLeave(s, input, { now: serverNow() })),
    ),
});

const team = router({
  calendar: requestRead
    .input(z.object({ from: date, to: date }))
    .query(({ ctx, input }) => ctx.scope((s) => teamCalendar(s, input))),
  whoIsOut: requestRead
    .input(z.object({ date }))
    .query(({ ctx, input }) => ctx.scope((s) => whoIsOut(s, input.date))),
});

const typeInput = z.object({
  id: id.optional(),
  code: z.string().trim().min(1).max(16),
  name: z.string().trim().min(2).max(80),
  category: z.enum(LEAVE_CATEGORIES),
  active: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  effectiveFrom: date,
  paid: z.boolean(),
  halfDaysAllowed: z.boolean(),
  documentAfterDays: z.number().int().min(0).max(365).nullable(),
  accrues: z.boolean(),
  eligibleGender: z.enum(['female', 'male']).nullable(),
  eligibleEmploymentTypes: z
    .array(z.enum(['permanent', 'fixed_term', 'probation', 'trainee', 'consultant']))
    .max(8),
  rules: typeRulesSchema.optional(),
});

const types = router({
  list: typeRead
    .input(z.object({ includeInactive: z.boolean().optional() }).default({}))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) =>
        listLeaveTypes(s, {
          asOf: await orgToday(s, serverNow()),
          ...(input.includeInactive ? { includeInactive: true } : {}),
        }),
      ),
    ),
  history: typeRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => leaveTypeHistory(s, input.id))),
  save: permissionProcedure('leave.type.manage')
    .input(typeInput)
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveOrSubmitLeaveType(s, input, { now: serverNow() })),
    ),
  changes: typeRead.query(({ ctx }) => ctx.scope((s) => listTypeChanges(s))),
  /** The payroll catalogue entries that can pay an encashment. */
  payComponents: permissionProcedure('leave.type.manage').query(({ ctx }) =>
    ctx.scope(async (s) => {
      const t = trustedSession(s);
      return t.tx
        .select({ key: payrollAdjustmentTypes.key, label: payrollAdjustmentTypes.label })
        .from(payrollAdjustmentTypes)
        .where(
          and(
            eq(payrollAdjustmentTypes.orgId, s.actor.orgId),
            eq(payrollAdjustmentTypes.kind, 'earning'),
            eq(payrollAdjustmentTypes.active, true),
          ),
        )
        .orderBy(payrollAdjustmentTypes.label);
    }),
  ),
});

const calendars = router({
  list: holidayRead
    .input(z.object({ year: z.number().int().min(2000).max(2100).optional() }).default({}))
    .query(({ ctx, input }) =>
      ctx.scope((s) => listCalendars(s, input.year ? { year: input.year } : {})),
    ),
  get: holidayRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getCalendar(s, input.id))),
  places: holidayManage.query(({ ctx }) =>
    ctx.scope(async (s) => {
      const t = trustedSession(s);
      const entities = await t.tx
        .select({ id: legalEntities.id, name: legalEntities.legalName })
        .from(legalEntities)
        .where(and(eq(legalEntities.orgId, s.actor.orgId), isNull(legalEntities.closedOn)));
      const places = await t.tx
        .select({ id: locations.id, name: locations.name, stateCode: locations.stateCode })
        .from(locations)
        .where(and(eq(locations.orgId, s.actor.orgId), isNull(locations.closedOn)));
      return { entities, locations: places };
    }),
  ),
  create: holidayManage
    .input(
      z.object({
        year: z.number().int().min(2000).max(2100),
        name: z.string().trim().min(2).max(80),
        scopeType: z.enum(HOLIDAY_SCOPES),
        scopeRef: z.string().max(64).nullable(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => createCalendar(s, input))),
  startChange: holidayManage
    .input(z.object({ calendarId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => startCalendarChange(s, input.calendarId))),
  saveHolidays: holidayManage
    .input(
      z.object({
        versionId: id,
        holidays: z
          .array(z.object({ date, label: z.string().max(80), kind: z.enum(HOLIDAY_KINDS) }))
          .max(120),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveHolidays(s, input))),
  submit: holidayManage
    .input(z.object({ versionId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => submitCalendar(s, input.versionId, { now: serverNow() })),
    ),
});

const policy = router({
  get: permissionProcedure('leave.policy.read').query(({ ctx }) =>
    ctx.scope(async (s) => {
      const asOf = await orgToday(s, serverNow());
      const t = trustedSession(s);
      const gradeRows = await t.tx
        .select({ code: grades.code })
        .from(grades)
        .where(eq(grades.orgId, s.actor.orgId))
        .orderBy(grades.rank);
      const typeRows = await t.tx
        .select({ code: leaveTypes.code, name: leaveTypes.name, category: leaveTypes.category })
        .from(leaveTypes)
        .where(eq(leaveTypes.orgId, s.actor.orgId))
        .orderBy(leaveTypes.sortOrder);
      const book = await policyBook(s);
      const gradeCodes = gradeRows.map((g) => g.code);
      // The statutory comparison is made for every state the organisation has a location in.
      const states = await t.tx
        .selectDistinct({ state: locations.stateCode })
        .from(locations)
        .where(eq(locations.orgId, s.actor.orgId));
      const shortfalls = states
        .map((x) => x.state)
        .filter((x): x is string => !!x)
        .flatMap((state) =>
          statutoryShortfalls(book, {
            date: asOf,
            stateCode: state,
            grades: gradeCodes,
            types: typeRows,
          }).map((f) => ({ ...f, stateCode: state })),
        );
      return {
        asOf,
        types: typeRows,
        matrix: readPolicyMatrix(
          book,
          asOf,
          gradeCodes,
          typeRows.map((x) => x.code),
        ),
        shortfalls,
      };
    }),
  ),
});

const balances = router({
  person: balanceRead
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) =>
      ctx.scope(async (s) =>
        balancesFor(s, { personId: input.personId, asOf: await orgToday(s, serverNow()) }),
      ),
    ),
  ledger: balanceRead
    .input(z.object({ personId: id, leaveTypeId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => ledgerFor(s, input))),
  overview: balanceRead.query(({ ctx }) =>
    ctx.scope(async (s) => balancesOverview(s, { asOf: await orgToday(s, serverNow()) })),
  ),
});

const adjustments = router({
  list: permissionProcedure('leave.adjustment.read')
    .input(z.object({ personId: id.optional() }).default({}))
    .query(({ ctx, input }) =>
      ctx.scope((s) => listAdjustments(s, input.personId ? { personId: input.personId } : {})),
    ),
  request: permissionProcedure('leave.adjustment.request')
    .input(
      z.object({
        personId: id,
        leaveTypeId: id,
        milliDays: z.number().int(),
        reason: z.string().max(600),
        leaveYear: z.enum(['current', 'previous']).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestAdjustment(s, input, { now: serverNow() })),
    ),
});

const lop = router({
  register: permissionProcedure('leave.lop.read')
    .input(z.object({ from: date, to: date, personId: id.optional() }))
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        lossOfPayRegister(s, {
          from: input.from,
          to: input.to,
          ...(input.personId ? { personId: input.personId } : {}),
        }),
      ),
    ),
  convert: permissionProcedure('leave.lop.manage')
    .input(z.object({ personId: id, date, reason: z.string().max(600) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => convertAbsenceToLossOfPay(s, input, { now: serverNow() })),
    ),
  reverse: permissionProcedure('leave.lop.manage')
    .input(z.object({ entryId: id, reason: z.string().max(600) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => reverseLossOfPay(s, input, { now: serverNow() })),
    ),
});

const exportRoutes = router({
  lossOfPay: permissionProcedure('leave.export.read')
    .input(z.object({ from: date, to: date, personIds: z.array(id).max(500).optional() }))
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        lossOfPay(s, {
          from: input.from,
          to: input.to,
          ...(input.personIds ? { personIds: input.personIds } : {}),
        }),
      ),
    ),
  leaveTaken: permissionProcedure('leave.export.read')
    .input(z.object({ from: date, to: date, personIds: z.array(id).max(500).optional() }))
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        leaveTaken(s, {
          from: input.from,
          to: input.to,
          ...(input.personIds ? { personIds: input.personIds } : {}),
        }),
      ),
    ),
});

const jobs = router({
  accrual: permissionProcedure('leave.accrual.run')
    .input(z.object({ from: date, to: date, personIds: z.array(id).max(500).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        runAccrual(
          s,
          {
            from: input.from,
            to: input.to,
            ...(input.personIds ? { personIds: input.personIds } : {}),
          },
          { now: serverNow() },
        ),
      ),
    ),
  compOff: permissionProcedure('leave.accrual.run')
    .input(z.object({ from: date, to: date }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => ({
        synced: await syncCompOffCredits(s, input, { now: serverNow() }),
        expiry: await runCompOffExpiry(s, { now: serverNow() }),
      })),
    ),
});

const documents = router({
  list: requestRead
    .input(z.object({ requestId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listLeaveDocuments(s, input.requestId))),
  requestUpload: requestCreate
    .input(
      z.object({
        requestId: id,
        kind: z.enum(['medical', 'fitness']).optional(),
        title: z.string().trim().min(1).max(120),
        fileName: z.string().trim().min(1).max(200),
        mediaType: z.string().max(100),
        sizeBytes: z
          .number()
          .int()
          .min(1)
          .max(5 * 1024 * 1024),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { requestId, ...rest } = input;
      return ctx.scope((s) => requestLeaveUpload(s, requestId, rest));
    }),
  complete: requestCreate
    .input(z.object({ requestId: id, intentId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => completeLeaveUpload(s, input.requestId, input.intentId)),
    ),
  download: requestRead
    .input(z.object({ requestId: id, documentId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => leaveDocumentDownload(s, input.requestId, input.documentId)),
    ),
});

/** The server's date, the organisation's (and the fixed clock of browser tests). */
const clock = typeRead.query(({ ctx }) =>
  ctx.scope(async (s) => {
    const now = serverNow();
    return { now: now.toISOString(), today: await orgToday(s, now) };
  }),
);

export const leave = router({
  clock,
  me,
  requests,
  team,
  types,
  calendars,
  policy,
  balances,
  adjustments,
  lop,
  export: exportRoutes,
  jobs,
  documents,
  overrides,
  settings,
  yearEnd,
  encashments,
  absences,
});
