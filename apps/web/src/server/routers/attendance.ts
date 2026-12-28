import { readFileSync } from 'node:fs';
import { myOvertimeMinimum, unapprovedWork } from '@solarhr/module-period-close';
import { z } from 'zod';
import { businessDate, ScopedSession, getFieldCipher, systemActor } from '@solarhr/core';
import { grades } from '@solarhr/db';
import { eq } from '@solarhr/db/orm';
import {
  acceptLocationNotice,
  assignRoster,
  dayDetail,
  endRoster,
  exportHolidayWorkClaims,
  listHolidayWorkClaims,
  listBoundaries,
  listPatterns,
  listRegularisations,
  listRoster,
  listShifts,
  locationRetention,
  locationSites,
  myMonth,
  noticePending,
  now,
  orgTimeZone,
  policyBook,
  punch,
  punchStatus,
  readPolicyMatrix,
  recomputeForPeople,
  recordCheckIn,
  recordSelfieConsent,
  requestRegularisation,
  rosterTargets,
  saveBoundary,
  saveLocationRetention,
  savePattern,
  saveShift,
  setClockOverride,
  setShiftActive,
  teamGrid,
  viewCheckInPhoto,
  viewDayLocations,
  viewSelfie,
  viewSiteDay,
  CHECK_IN_NOTE_MAX,
  CHECK_IN_PLACE_MAX,
  MAX_LOCATION_RETENTION_DAYS,
  PRESENCE_KINDS,
  REGULARISATION_KINDS,
  closeSentBackDuty,
  sentBackDutyRequests,
  ROSTER_TARGETS,
  answerDutyProposal,
  cancelRestDay,
  giveRestDay,
  restDays,
  restDaySchema,
  dutyProposalSchema,
  dutyRequestSchema,
  myDutyProposals,
  myDutyReports,
  myDutyRequests,
  proposeDuty,
  requestDuty,
} from '@solarhr/module-attendance';
import { permissionProcedure, router } from '../trpc';

/*
 * Attendance (WP-20). Every procedure goes through the module's services, which apply permission
 * and scope; this file validates the shape of the input and picks the clock. The clock is the
 * server's own; browser tests may point ATTENDANCE_TEST_CLOCK_FILE at a file holding an instant
 * (ignored in production), so the story can be told with fixed times instead of waiting.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * Browser tests may point ATTENDANCE_TEST_CLOCK_FILE at a file holding an instant. It replaces the
 * module's clock for the whole web server (so approval handlers see the same time), outside
 * production only. Everywhere else the real clock applies.
 */
function readTestClock(): Date {
  const file = process.env.ATTENDANCE_TEST_CLOCK_FILE;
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
if (process.env.ATTENDANCE_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setClockOverride(readTestClock);
}
const serverNow = (): Date => now();

const position = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(100_000),
});

const punchProcedure = permissionProcedure('attendance.punch.self');
const readProcedure = permissionProcedure('attendance.record.read');
const rosterRead = permissionProcedure('attendance.roster.read');
const rosterManage = permissionProcedure('attendance.roster.manage');

const me = router({
  status: punchProcedure.query(({ ctx }) => ctx.scope((s) => punchStatus(s, { now: serverNow() }))),
  punch: punchProcedure
    .input(
      z.object({
        idempotencyKey: z.string().min(8).max(128),
        source: z.enum(['web', 'phone']),
        kind: z.enum(PRESENCE_KINDS).optional(),
        clientTime: z.string().max(40).nullish(),
        expect: z.enum(['in', 'out']).optional(),
        position: position.nullish(),
        selfie: z
          .object({
            mediaType: z.enum(['image/jpeg', 'image/png']),
            base64: z.string().max(3_000_000),
          })
          .nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => punch(s, input, { now: serverNow() }))),
  consent: punchProcedure
    .input(z.object({ text: z.string().min(10).max(1000) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => recordSelfieConsent(s, input.text))),
  acceptNotice: punchProcedure
    .input(
      z.object({
        text: z.string().min(10).max(3000),
        retentionDays: z.number().int(),
        version: z.string().max(20),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => acceptLocationNotice(s, input, { now: serverNow() })),
    ),
  checkIn: punchProcedure
    .input(
      z.object({
        idempotencyKey: z.string().min(8).max(128),
        place: z.string().max(CHECK_IN_PLACE_MAX).nullish(),
        note: z.string().max(CHECK_IN_NOTE_MAX).nullish(),
        position: position.nullish(),
        photo: z.object({ base64: z.string().max(3_000_000) }).nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => recordCheckIn(s, input, { now: serverNow() }))),
  month: readProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }))
    .query(({ ctx, input }) => ctx.scope((s) => myMonth(s, input, { now: serverNow() }))),
});

const day = router({
  get: readProcedure
    .input(z.object({ personId: id, date }))
    .query(({ ctx, input }) => ctx.scope((s) => dayDetail(s, input, { now: serverNow() }))),
});

const selfie = router({
  view: permissionProcedure('attendance.selfie.view')
    .input(z.object({ punchId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => viewSelfie(s, input.punchId))),
});

const team = router({
  grid: readProcedure
    .input(
      z.object({
        from: date,
        to: date,
        departmentId: id.optional(),
        search: z.string().trim().max(80).optional(),
        onlyIssues: z.boolean().optional(),
      }),
    )
    .query(({ ctx, input }) => ctx.scope((s) => teamGrid(s, input, { now: serverNow() }))),
});

const regularisations = router({
  request: permissionProcedure('attendance.regularisation.request')
    .input(
      z.object({
        workDate: date,
        kind: z.enum(REGULARISATION_KINDS),
        requestedIn: z.string().max(40).nullish(),
        requestedOut: z.string().max(40).nullish(),
        reason: z.string().max(600),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => requestRegularisation(s, input, { now: serverNow() })),
    ),
  list: permissionProcedure('attendance.regularisation.read')
    .input(
      z
        .object({
          status: z
            .array(z.enum(['pending', 'approved', 'rejected', 'withdrawn', 'sent_back']))
            .optional(),
          from: date.optional(),
          to: date.optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        listRegularisations(s, {
          ...(input.status ? { status: input.status } : {}),
          ...(input.from ? { from: input.from } : {}),
          ...(input.to ? { to: input.to } : {}),
        }),
      ),
    ),
});

const claims = router({
  list: permissionProcedure('attendance.holiday_work.read')
    .input(
      z.object({
        from: date,
        to: date,
        status: z
          .array(z.enum(['pending', 'approved', 'rejected', 'withdrawn', 'sent_back']))
          .optional(),
      }),
    )
    .query(({ ctx, input }) =>
      ctx.scope((s) =>
        listHolidayWorkClaims(s, {
          from: input.from,
          to: input.to,
          ...(input.status ? { status: input.status } : {}),
        }),
      ),
    ),
  export: permissionProcedure('attendance.holiday_work.export')
    .input(z.object({ from: date, to: date }))
    .query(({ ctx, input }) => ctx.scope((s) => exportHolidayWorkClaims(s, input))),
});

const breakInput = z.object({ start: clock, end: clock, paid: z.boolean() });

const shifts = router({
  list: rosterRead.query(({ ctx }) => ctx.scope((s) => listShifts(s))),
  save: rosterManage
    .input(
      z.object({
        id: id.optional(),
        code: z.string().trim().min(1).max(32),
        name: z.string().trim().min(1).max(80),
        effectiveFrom: date,
        startTime: clock,
        endTime: clock,
        breaks: z.array(breakInput).max(6),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveShift(s, input))),
  setActive: rosterManage
    .input(z.object({ id, active: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => setShiftActive(s, input.id, input.active));
      return { id: input.id };
    }),
});

const patterns = router({
  list: rosterRead.query(({ ctx }) => ctx.scope((s) => listPatterns(s))),
  save: rosterManage
    .input(
      z.object({
        id: id.optional(),
        code: z.string().trim().min(1).max(32),
        name: z.string().trim().min(1).max(80),
        effectiveFrom: date,
        offDays: z
          .array(
            z.object({
              weekday: z.number().int().min(0).max(6),
              weeks: z.array(z.number().int().min(1).max(5)).min(1).nullable(),
            }),
          )
          .max(7),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => savePattern(s, input))),
});

const roster = router({
  list: rosterRead.query(({ ctx }) => ctx.scope((s) => listRoster(s))),
  targets: rosterManage.query(({ ctx }) => ctx.scope((s) => rosterTargets(s))),
  assign: rosterManage
    .input(
      z.object({
        targetType: z.enum(ROSTER_TARGETS),
        targetId: id.nullable(),
        shiftId: id,
        weekPatternId: id,
        effectiveFrom: date,
        effectiveTo: date.nullish(),
        note: z.string().trim().max(200).nullish(),
        replace: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => assignRoster(s, input))),
  end: rosterManage.input(z.object({ id, effectiveTo: date })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => endRoster(s, input.id, input.effectiveTo));
    return { id: input.id };
  }),
});

const locationViewer = permissionProcedure('attendance.location.view');

/*
 * Where people punched and checked in. The views are mutations on purpose: each one is audited, so
 * it happens when someone asks to see it and is never refetched or prefetched.
 */
const places = router({
  day: readProcedure
    .input(z.object({ personId: id, date }))
    .mutation(({ ctx, input }) => ctx.scope((s) => viewDayLocations(s, input))),
  site: locationViewer
    .input(z.object({ siteId: id, date }))
    .mutation(({ ctx, input }) => ctx.scope((s) => viewSiteDay(s, input))),
  photo: readProcedure
    .input(z.object({ checkInId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => viewCheckInPhoto(s, input.checkInId))),
  sites: locationViewer.query(({ ctx }) => ctx.scope((s) => locationSites(s))),
  pending: locationViewer.query(({ ctx }) =>
    ctx.scope((s) => noticePending(s, { now: serverNow() })),
  ),
  retention: locationViewer.query(({ ctx }) => ctx.scope((s) => locationRetention(s))),
  saveRetention: permissionProcedure('attendance.location.manage')
    .input(z.object({ retentionDays: z.number().int().min(1).max(MAX_LOCATION_RETENTION_DAYS) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveLocationRetention(s, input))),
});

const boundaries = router({
  list: rosterRead.query(({ ctx }) => ctx.scope((s) => listBoundaries(s))),
  save: permissionProcedure('attendance.location.manage')
    .input(
      z.object({
        locationId: id,
        centreLat: z.number().min(-90).max(90),
        centreLng: z.number().min(-180).max(180),
        radiusM: z.number().int().min(1).max(100_000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => saveBoundary(s, input));
      return { locationId: input.locationId };
    }),
});

const policy = router({
  get: permissionProcedure('attendance.policy.read').query(({ ctx }) =>
    ctx.scope(async (s) => {
      const tz = await orgTimeZone(s);
      const asOf = businessDate(tz, serverNow());
      const system = new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());
      const gradeRows = await system.tx
        .select({ code: grades.code })
        .from(grades)
        .where(eq(grades.orgId, s.actor.orgId))
        .orderBy(grades.rank);
      return {
        asOf,
        matrix: readPolicyMatrix(
          await policyBook(s),
          asOf,
          gradeRows.map((g) => g.code),
        ),
      };
    }),
  ),
});

const recompute = router({
  run: permissionProcedure('attendance.record.recompute')
    .input(z.object({ personIds: z.array(id).min(1).max(200), from: date, to: date }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => recomputeForPeople(s, input, { now: serverNow() })),
    ),
});

/** The server's date and time, for screens that must agree with it (and with a fixed browser-test clock). */
const clockRoute = readProcedure.query(({ ctx }) =>
  ctx.scope(async (s) => {
    const now = serverNow();
    const timeZone = await orgTimeZone(s);
    return { now: now.toISOString(), today: businessDate(timeZone, now), timeZone };
  }),
);

/** Approval asked before extra work: your own requests, and asking. */
const duty = router({
  /** Extra work in the reader's attendance scope that nobody approved beforehand. */
  unapproved: permissionProcedure('attendance.record.read')
    .input(z.object({ from: z.iso.date(), to: z.iso.date() }))
    .query(({ ctx, input }) => ctx.scope((s) => unapprovedWork(s, input))),
  /** The overtime minimum of the caller's grade on a date, for the request form. */
  minimum: punchProcedure
    .input(z.object({ date: z.iso.date() }))
    .query(({ ctx, input }) => ctx.scope((s) => myOvertimeMinimum(s, input))),
  /** Sent-back requests HR may close, and closing one with its reason. */
  sentBack: permissionProcedure('attendance.duty.close').query(({ ctx }) =>
    ctx.scope((s) => sentBackDutyRequests(s)),
  ),
  closeSentBack: permissionProcedure('attendance.duty.close')
    .input(z.object({ id: z.uuid(), reason: z.string().trim().min(3).max(500) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => closeSentBackDuty(s, input, { now: serverNow() })),
    ),
  mine: punchProcedure.query(({ ctx }) => ctx.scope((s) => myDutyRequests(s))),
  request: punchProcedure
    .input(dutyRequestSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => requestDuty(s, input, { now: serverNow() }))),
  /** A reporting manager's side: who can be asked, asking, and what became of each. */
  reports: punchProcedure.query(({ ctx }) =>
    ctx.scope((s) => myDutyReports(s, { now: serverNow() })),
  ),
  propose: punchProcedure
    .input(dutyProposalSchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeDuty(s, input, { now: serverNow() }))),
  proposed: punchProcedure.query(({ ctx }) => ctx.scope((s) => myDutyProposals(s))),
  /** Rest days owed for weekly offs worked and those given; HR records and takes back. */
  restDays: permissionProcedure('attendance.holiday_work.read').query(({ ctx }) =>
    ctx.scope((s) => restDays(s, { now: serverNow() })),
  ),
  giveRestDay: permissionProcedure('attendance.rest_day.record')
    .input(restDaySchema)
    .mutation(({ ctx, input }) => ctx.scope((s) => giveRestDay(s, input, { now: serverNow() }))),
  cancelRestDay: permissionProcedure('attendance.rest_day.record')
    .input(z.object({ id: z.uuid() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => cancelRestDay(s, input, { now: serverNow() }))),
  /** The worker's own answer to a proposal. */
  answer: punchProcedure
    .input(z.object({ id: z.uuid(), accept: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => answerDutyProposal(s, input, { now: serverNow() })),
    ),
});

export const attendance = router({
  duty,
  clock: clockRoute,
  me,
  day,
  selfie,
  team,
  regularisations,
  claims,
  shifts,
  patterns,
  roster,
  boundaries,
  places,
  policy,
  recompute,
});
