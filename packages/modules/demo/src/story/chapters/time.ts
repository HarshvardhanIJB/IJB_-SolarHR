import { and, eq, gte, inArray, isNull, like, lte, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceHolidayClaims,
  attendancePunches,
  attendanceRegularisations,
  employments,
  leaveHolidayCalendars,
  leaveHolidayCalendarVersions,
  leaveHolidays,
  leaveLossOfPay,
  leaveRequests,
  periodCloseOvertime,
  periodClosePeriods,
  periodCloseRequests,
  leaveTypes,
  people,
  positionVersions,
  locations,
  personOvertimeClasses,
} from '@solarhr/db';
import {
  HOLIDAY_WORK_ENTITY,
  recomputeDays,
  REGULARISATION_ENTITY,
  requestRegularisation,
} from '@solarhr/module-attendance';
import {
  applyForLeave,
  balancesFor,
  completeLeaveUpload,
  convertAbsenceToLossOfPay,
  requestLeaveUpload,
  createCalendar,
  listCalendars,
  REQUEST_ENTITY,
  registerLeaveSeams,
  runAccrual,
  runCompOffJob,
  saveHolidays,
  submitCalendar,
  CALENDAR_ENTITY,
} from '@solarhr/module-leave';
import {
  CLOSE_ENTITY,
  computePeriodOvertime,
  convertRemainingAbsences,
  OVERTIME_ENTITY,
  lineOverview,
  periodsFor,
  prepareClose,
  signOff,
} from '@solarhr/module-period-close';
import { addDays, addMonths, businessDateOf, eachDay, hashOf, lastDayOf, weekday } from '../clock';
import type { StoryContext, Tally } from '../context';
import { monthIndex, periodPlan, PUNCH_KEY, timeline, type Timeline } from '../timeline';
import { awayOn, CAME_BACK, CAME_BACK_MONTH, daysAway, STOPPED_COMING } from './absence';
import { CAST } from '../cast';
import { simplePdf } from '@solarhr/module-joining';
import { JOINER_NAMES, realTimeStore } from './joiners';
import { decideLateArrivals, LATE_CASES, LATE_NAMES } from './late';
import {
  claimsOfExtraWork,
  ensureOvertimeSetup,
  extraWork,
  requestStates,
  settleExtraWork,
  takeCompOff,
  verifyRegisters,
} from './overtime';
import { FIELD_PEOPLE, fieldDayTold, punchedDays, tellFieldDay } from './field-day';
import { saveDemoCodes } from './muster';
import { HR, HR_CHECKER, part, storyPersonIds, type Chapter } from './shared';
import { logWeeks } from './timesheets';

/*
 * Time: punches for every person on every working day of the story's months up to yesterday (with
 * ordinary variety: late arrivals, a day at home, a missed punch, a day on site, a Sunday worked),
 * leave applied for and decided by the reporting manager, corrections (approved, rejected, one
 * waiting), the next year's holiday calendar through its approval, then each attendance period behind
 * today signed off up the line, checked and closed through its approval. Accrual runs as the leave
 * job would.
 *
 * Raw inserts: attendance punches only (no service can stamp a punch in the past: the punch service
 * takes the time from the server; this follows the attendance browser tests' `seedDemoDays`), then
 * the days are recomputed through attendance's own `recomputeDays`.
 */

/** The logins whose own leave and corrections the story records, and who decides them. */
const MANAGER_OF: Record<string, string> = {
  employee: 'manager',
  interviewer: 'manager',
  hrexec: HR,
  [HR]: 'director',
  manager: 'director',
  payroll: 'director',
  itsupport: 'director',
  officeadmin: 'director',
  payrollexec: 'payroll',
  director: HR,
};

interface LeavePlan {
  /** Month of the story (0 = first month of the history); 'current' = today's month. */
  month: number | 'current';
  who: string;
  type: string;
  /** Day of the month the leave starts (moved to the next working day). */
  day: number;
  days: number;
  outcome: 'approved' | 'rejected' | 'pending';
  reason: string;
}

const LEAVE_PLAN: LeavePlan[] = [
  {
    month: 0,
    who: 'employee',
    type: 'CL',
    day: 8,
    days: 1,
    outcome: 'approved',
    reason: 'Family function in Satara',
  },
  {
    month: 0,
    who: 'hrexec',
    type: 'SL',
    day: 15,
    days: 1,
    outcome: 'approved',
    reason: 'Fever, resting at home',
  },
  {
    month: 1,
    who: 'interviewer',
    type: 'EL',
    day: 6,
    days: 3,
    outcome: 'approved',
    reason: 'Short holiday with family',
  },
  {
    month: 1,
    who: HR,
    type: 'CL',
    day: 20,
    days: 1,
    outcome: 'approved',
    reason: 'Bank and house paperwork',
  },
  {
    month: 1,
    who: 'officeadmin',
    type: 'SL',
    day: 12,
    days: 2,
    outcome: 'approved',
    reason: 'Viral fever',
  },
  {
    month: 2,
    who: 'payroll',
    type: 'EL',
    day: 9,
    days: 2,
    outcome: 'approved',
    reason: 'Visiting parents',
  },
  {
    month: 2,
    who: 'employee',
    type: 'CL',
    day: 17,
    days: 1,
    outcome: 'rejected',
    reason: 'Personal work',
  },
  {
    month: 2,
    who: 'itsupport',
    type: 'CL',
    day: 4,
    days: 1,
    outcome: 'approved',
    reason: 'Moving house',
  },
  {
    month: 1,
    who: 'payrollexec',
    type: 'EL',
    day: 22,
    days: 2,
    outcome: 'approved',
    reason: 'Cousin’s wedding in Nagpur',
  },
  {
    month: 2,
    who: 'director',
    type: 'CL',
    day: 11,
    days: 1,
    outcome: 'approved',
    reason: 'School annual day of my daughter',
  },
  {
    month: 'current',
    who: 'interviewer',
    type: 'CL',
    day: 7,
    days: 1,
    outcome: 'pending',
    reason: "Sister's wedding preparations",
  },
  {
    month: 'current',
    who: 'hrexec',
    type: 'EL',
    day: 14,
    days: 2,
    outcome: 'approved',
    reason: 'Trip home for the festival',
  },
  {
    month: 'current',
    who: 'officeadmin',
    type: 'EL',
    day: 18,
    days: 2,
    outcome: 'pending',
    reason: 'Visiting family in Kolhapur',
  },
  {
    month: 'current',
    who: 'manager',
    type: 'CL',
    day: 9,
    days: 1,
    outcome: 'pending',
    reason: 'School admission interview for my son',
  },
];

/** Days nobody explained (no punch, no leave): they become loss of pay when the period closes. */
const ABSENCES: { month: number; seat: string | null; name?: string; day: number }[] = [
  { month: 1, seat: null, name: 'Ganesh Demo-More', day: 14 },
];

interface Places {
  /** Person id → their login key, for people with a demo login. */
  loginOf: Map<string, string>;
  /** Login key → person id. */
  personOf: Map<string, string>;
}

async function logins(ctx: StoryContext): Promise<Places> {
  const rows = await ctx.db
    .select({ personId: people.id, userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), sql`${people.userId} is not null`));
  const loginOf = new Map<string, string>();
  const personOf = new Map<string, string>();
  for (const key of Object.keys(MANAGER_OF).concat(['director'])) {
    if (!(await ctx.hasUser(key))) continue;
    const userId = await ctx.userId(key);
    const row = rows.find((r) => r.userId === userId);
    if (!row) continue;
    loginOf.set(row.personId, key);
    personOf.set(key, row.personId);
  }
  return { loginOf, personOf };
}

/** A working day on or after a date (not Sunday, not the 2nd or 4th Saturday, not a holiday). */
function workingOnOrAfter(date: string, holidays: Set<string>): string {
  let d = date;
  while (!isWorkingDay(d, holidays)) d = addDays(d, 1);
  return d;
}

function isWorkingDay(date: string, holidays: Set<string>): boolean {
  const w = weekday(date);
  if (w === 0) return false;
  const week = Math.ceil(Number(date.slice(8, 10)) / 7);
  if (w === 6 && (week === 2 || week === 4)) return false;
  return !holidays.has(date);
}

function dayInMonth(month: string, day: number): string {
  const last = Number(lastDayOf(month).slice(8, 10));
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

async function fixedHolidays(ctx: StoryContext): Promise<Set<string>> {
  const rows = await ctx.db
    .select({ date: leaveHolidays.date })
    .from(leaveHolidays)
    .innerJoin(
      leaveHolidayCalendarVersions,
      eq(leaveHolidayCalendarVersions.id, leaveHolidays.versionId),
    )
    .innerJoin(
      leaveHolidayCalendars,
      eq(leaveHolidayCalendars.id, leaveHolidayCalendarVersions.calendarId),
    )
    .where(
      and(
        eq(leaveHolidays.orgId, ctx.orgId),
        eq(leaveHolidays.kind, 'fixed'),
        eq(leaveHolidayCalendarVersions.status, 'published'),
        eq(leaveHolidayCalendars.scopeType, 'all'),
      ),
    );
  return new Set(rows.map((r) => r.date));
}

// ---------------------------------------------------------------------------------------------
// Holiday calendar

/** Invented demo holidays of a year (the same days as the leave seed's 2026 calendar). */
function demoHolidays(year: number) {
  return [
    { date: `${year}-01-26`, label: 'Republic Day', kind: 'fixed' as const },
    { date: `${year}-08-15`, label: 'Independence Day', kind: 'fixed' as const },
    { date: `${year}-10-02`, label: 'Gandhi Jayanti', kind: 'fixed' as const },
    { date: `${year}-11-11`, label: 'Demo Foundation Day', kind: 'fixed' as const },
    { date: `${year}-12-25`, label: 'Christmas Day', kind: 'fixed' as const },
    { date: `${year}-03-22`, label: 'Demo Regional Festival', kind: 'optional' as const },
    { date: `${year}-12-03`, label: 'Demo Harvest Day', kind: 'optional' as const },
  ];
}

/** The calendar of every year the story reaches (and next year's from October), made and approved. */
async function ensureCalendars(ctx: StoryContext, tally: Tally, line: Timeline) {
  const thisYear = Number(ctx.today.slice(0, 4));
  const years = new Set<number>([Number(line.start.slice(0, 4)), thisYear]);
  if (Number(ctx.today.slice(5, 7)) >= 10) years.add(thisYear + 1);
  const existing = await ctx.as(HR, (s) => listCalendars(s));
  for (const year of [...years].sort()) {
    const mine = existing.find((c) => c.year === year && c.scopeType === 'all');
    if (mine?.published) {
      tally.add('calendars kept');
      continue;
    }
    const decided =
      ctx.clock.at(`${year - 1}-11-20`) < ctx.clock.now
        ? ctx.clock.at(`${year - 1}-11-20`)
        : ctx.clock.now;
    ctx.clock.pin(decided);
    let calendarId = mine?.id;
    if (!calendarId) {
      const made = await ctx.as(HR, (s) =>
        createCalendar(s, {
          year,
          name: `Demo company holidays ${year}`,
          scopeType: 'all',
          scopeRef: null,
        }),
      );
      calendarId = made.id;
    }
    const detail = (await ctx.as(HR, (s) => listCalendars(s))).find((c) => c.id === calendarId);
    const draft = detail?.open;
    if (draft && draft.status === 'draft') {
      await ctx.as(HR, (s) =>
        saveHolidays(s, { versionId: draft.id, holidays: demoHolidays(year) }),
      );
      await ctx.as(HR, (s) => submitCalendar(s, draft.id, { now: decided }));
    }
    const open = (await ctx.as(HR, (s) => listCalendars(s))).find((c) => c.id === calendarId)?.open;
    if (open?.status === 'pending') {
      const request = await ctx.requestOf(CALENDAR_ENTITY, open.id);
      if (request?.status === 'pending') await ctx.approve(request.id, HR_CHECKER, decided);
      tally.add('calendars approved');
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Leave

async function leaveTypeIds(ctx: StoryContext): Promise<Map<string, string>> {
  const rows = await ctx.db
    .select({ id: leaveTypes.id, code: leaveTypes.code })
    .from(leaveTypes)
    .where(eq(leaveTypes.orgId, ctx.orgId));
  return new Map(rows.map((r) => [r.code, r.id]));
}

/** Accrual up to a day: a year before the story's first month on, or from `since` when given. */
async function accrue(ctx: StoryContext, line: Timeline, upTo: string, since?: string) {
  const from = since ?? `${addMonths(line.start, -12)}-01`;
  const at =
    ctx.clock.at(upTo, '23:00') < ctx.clock.now ? ctx.clock.at(upTo, '23:00') : ctx.clock.now;
  ctx.clock.pin(at);
  await ctx.asSystem((s) => runAccrual(s, { from, to: upTo }, { now: at }));
}

/** Leave of a month: applied five days ahead, decided the next day by the reporting manager. */
async function leaveOfMonth(
  ctx: StoryContext,
  tally: Tally,
  plans: LeavePlan[],
  month: string,
  holidays: Set<string>,
  places: Places,
  beforeApply: () => Promise<void>,
): Promise<void> {
  const types = await leaveTypeIds(ctx);
  for (const plan of plans) {
    const personId = places.personOf.get(plan.who);
    const typeId = types.get(plan.type);
    if (!personId || !typeId) continue;
    const base =
      plan.month === 'current'
        ? addDays(ctx.today, plan.day)
        : workingOnOrAfter(dayInMonth(month, plan.day), holidays);
    const from = workingOnOrAfter(base, holidays);
    let to = from;
    for (let n = 1; n < plan.days; n += 1) to = workingOnOrAfter(addDays(to, 1), holidays);
    const [existing] = await ctx.db
      .select({ id: leaveRequests.id, status: leaveRequests.status })
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.personId, personId),
          lte(leaveRequests.fromDate, to),
          gte(leaveRequests.toDate, from),
        ),
      );
    if (existing) {
      tally.add('leave requests kept');
      continue;
    }
    // A day already recorded without this leave (a site where this month is history already) is
    // left as it is: the story never rewrites a past day.
    if (plan.month !== 'current') {
      const [punched] = await ctx.db
        .select({ id: attendancePunches.id })
        .from(attendancePunches)
        .where(
          and(
            eq(attendancePunches.personId, personId),
            gte(attendancePunches.punchedAt, ctx.clock.at(from, '00:00')),
            lte(attendancePunches.punchedAt, ctx.clock.at(to, '23:59')),
          ),
        )
        .limit(1);
      if (punched) continue;
    }
    const applied =
      plan.month === 'current' ? ctx.clock.now : ctx.clock.at(addDays(from, -5), '11:00');
    ctx.clock.pin(applied);
    await beforeApply();
    ctx.clock.pin(applied);
    await part(tally, `leave of ${plan.who} from ${from}`, async () => {
      const request = await ctx.as(plan.who, (s) =>
        applyForLeave(
          s,
          {
            leaveTypeId: typeId,
            fromDate: from,
            toDate: to,
            startPortion: 'full',
            endPortion: 'full',
            reason: plan.reason,
          },
          { now: applied },
        ),
      );
      tally.add('leave requests added');
      if (plan.outcome === 'pending') return;
      const decided = ctx.clock.at(addDays(from, -4), '10:30');
      ctx.clock.pin(decided);
      const approval = await ctx.requestOf(REQUEST_ENTITY, request.id);
      if (!approval) return;
      if (plan.outcome === 'approved')
        await ctx.approveAll(
          REQUEST_ENTITY,
          request.id,
          [MANAGER_OF[plan.who]!, HR, HR_CHECKER],
          decided,
        );
      else
        await ctx.reject(
          approval.id,
          MANAGER_OF[plan.who]!,
          decided,
          'The design review is that day; please take another day.',
        );
    });
  }
}

/**
 * Who is out on a release day, in the order they are asked: two people of the engineering team (the
 * only ones its manager sees), each with three kinds of leave. An honest reason goes with each.
 */
export const OUT_PLANS = [
  { who: 'interviewer', type: 'SL', reason: 'Down with a fever, resting at home for two days' },
  { who: 'employee', type: 'CL', reason: 'Moving to a new flat and settling in' },
  { who: 'interviewer', type: 'EL', reason: 'Two days away with family' },
  { who: 'employee', type: 'SL', reason: 'Back pain, the doctor advised two days of rest' },
  { who: 'interviewer', type: 'CL', reason: 'Parents visiting, and papers to sign at the bank' },
  { who: 'employee', type: 'EL', reason: 'Short trip to the family home' },
] as const;

/** What the story leaves of each kind of leave for whoever uses the demo, in thousandths of a day. */
export const OUT_RESERVE_MILLI = 2_000;

/**
 * Someone of the engineering team is out on the release day and the working day after it, so "who is
 * out" has someone to show. A release never uses a balance up: leave is taken only while two days of
 * that kind would be left after it; otherwise the next person and kind in OUT_PLANS is tried, and when
 * none has the days, nobody is out and the story says so.
 */
async function outToday(ctx: StoryContext, tally: Tally, holidays: Set<string>, places: Places) {
  if (!isWorkingDay(ctx.today, holidays)) return;
  const from = ctx.today;
  const to = workingOnOrAfter(addDays(from, 1), holidays);
  const away = [...new Set(OUT_PLANS.map((p) => p.who))]
    .map((key) => places.personOf.get(key))
    .filter((id): id is string => Boolean(id));
  if (away.length === 0) return;
  const taken = await ctx.db
    .select({
      personId: leaveRequests.personId,
      from: leaveRequests.fromDate,
      to: leaveRequests.toDate,
    })
    .from(leaveRequests)
    .where(
      and(
        inArray(leaveRequests.personId, away),
        sql`${leaveRequests.status} in ('pending', 'approved')`,
        lte(leaveRequests.fromDate, to),
        gte(leaveRequests.toDate, from),
      ),
    );
  if (taken.some((r) => r.from <= from && r.to >= from)) return;
  const morning = ctx.clock.at(from, '08:30');
  const applied = morning < ctx.clock.now ? morning : ctx.clock.now;
  const decided = new Date(Math.min(applied.getTime() + 45 * 60_000, ctx.clock.now.getTime()));
  ctx.clock.pin(applied);
  for (const plan of OUT_PLANS) {
    const personId = places.personOf.get(plan.who);
    // Someone with leave of their own on the second day is not asked.
    if (!personId || taken.some((r) => r.personId === personId)) continue;
    const balance = (await ctx.as(plan.who, (s) => balancesFor(s, { personId, asOf: from }))).find(
      (b) => b.code === plan.type,
    );
    if (!balance?.eligible) continue;
    if (balance.availableMilli - balance.pendingMilli - 2_000 < OUT_RESERVE_MILLI) continue;
    try {
      await takeLeave(ctx, tally, plan, balance.leaveTypeId, { from, to }, { applied, decided });
    } catch (error) {
      // A rule of the company refuses this one (too close to another leave, say): the next is asked.
      if (String((error as { code?: string }).code).startsWith('errors.leave.')) continue;
      tally.skip(`leave of the ${plan.who} on ${from} (${(error as Error).message.slice(0, 160)})`);
    }
    return;
  }
  tally.note('nobody is out today: the team keeps its last two days of each kind of leave');
}

async function takeLeave(
  ctx: StoryContext,
  tally: Tally,
  plan: (typeof OUT_PLANS)[number],
  leaveTypeId: string,
  days: { from: string; to: string },
  at: { applied: Date; decided: Date },
) {
  const request = await ctx.as(plan.who, (s) =>
    applyForLeave(
      s,
      {
        leaveTypeId,
        fromDate: days.from,
        toDate: days.to,
        startPortion: 'full',
        endPortion: 'full',
        reason: plan.reason,
      },
      { now: at.applied },
    ),
  );
  ctx.clock.pin(at.decided);
  await ctx.approveAll(REQUEST_ENTITY, request.id, ['manager', HR, HR_CHECKER], at.decided);
  tally.add('leave requests added');
  if (plan.type !== 'SL') return;
  // The doctor's note, sent from the phone the same morning.
  const store = realTimeStore();
  const bytes = Buffer.from(
    simplePdf('Demo document: medical certificate', [
      'Advised rest for two days.',
      'Invented for the SolarHR demo. It belongs to no real person.',
    ]),
  );
  const upload = {
    title: 'Medical certificate',
    fileName: 'medical-certificate.pdf',
    mediaType: 'application/pdf',
    sizeBytes: bytes.length,
  };
  const ticket = await ctx.as(plan.who, (s) =>
    requestLeaveUpload(s, request.id, upload, { store }),
  );
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`the storage refused the upload (${response.status})`);
  await ctx.as(plan.who, (s) => completeLeaveUpload(s, request.id, ticket.intentId, { store }));
}

/** Whose overtime the story works out: its cast and joiners, and everyone it has classed. */
async function overtimePeople(ctx: StoryContext): Promise<Set<string>> {
  const ids = await storyPersonIds(ctx, [...CAST.map((m) => m.name), ...JOINER_NAMES]);
  const classed = await ctx.db
    .select({ personId: personOvertimeClasses.personId })
    .from(personOvertimeClasses)
    .where(eq(personOvertimeClasses.orgId, ctx.orgId));
  return new Set([...ids, ...classed.map((c) => c.personId)]);
}

/** An overtime line whose approval request is still waiting. */
const overtimeWaits = sql`exists (select 1 from approval_requests r
  where r.org_id = ${periodCloseOvertime.orgId} and r.entity_type = ${OVERTIME_ENTITY}
    and r.entity_id = ${periodCloseOvertime.id} and r.status = 'pending')`;

/**
 * Overtime of the period holding `day` in each company, worked out by HR for the story's people
 * (only HR may for everyone: a manager only for their own team), once a period, from the story's
 * punches. Each period that ends is worked out before it is checked and closed; the open one, its
 * days so far.
 */
async function overtimeOf(ctx: StoryContext, tally: Tally, line: Timeline, day: string, at: Date) {
  for (const entity of line.entities) {
    // Read through the product (it makes the period's row on first use, as a screen would).
    const periods = await ctx.as(HR, (s) =>
      periodsFor(s, { legalEntityId: entity.id, from: day, to: day }),
    );
    const period = periods.find((p) => p.status === 'open');
    if (!period) continue;
    // Worked out again each time: a day approved and worked since would otherwise hold the close.
    const storyIds = await overtimePeople(ctx);
    ctx.clock.pin(at);
    const summary = await ctx.as(HR, (s) =>
      computePeriodOvertime(s, { periodId: period.id, personIds: [...storyIds] }, { now: at }),
    );
    tally.add('overtime worked out', summary.created);
    // HR sent it, so the reporting manager (or, without one in the demo, a second HR person) decides
    // it: the engine leaves the submitter out. An unapproved line would hold the period's close.
    const rows = await ctx.db
      .select({ id: periodCloseOvertime.id })
      .from(periodCloseOvertime)
      .where(and(eq(periodCloseOvertime.periodId, period.id), overtimeWaits));
    for (const row of rows) {
      await ctx.approveAll(OVERTIME_ENTITY, row.id, ['manager', 'director', HR_CHECKER], at);
      tally.add('overtime approved');
    }
  }
}

/** Who misses a day without notice this month: one of the cast by turn, on the 3rd working day. */
const ABSENT_BY_TURN = [
  'Manoj Demo-Yadav',
  'Suresh Demo-Reddy',
  'Kavya Demo-Patel',
  'Jignesh Demo-Parmar',
  'Imran Demo-Qureshi',
  'Deepak Demo-Rathod',
];

function monthsAbsence(
  month: string,
  holidays: Set<string>,
  team: Employed[],
  yesterday: string,
): { personId: string; date: string } | null {
  const name = ABSENT_BY_TURN[Number(month.slice(5, 7)) % ABSENT_BY_TURN.length]!;
  const person = team.find((t) => t.fullName === name);
  let date = workingOnOrAfter(`${month}-01`, holidays);
  for (let n = 0; n < 2; n += 1) date = workingOnOrAfter(addDays(date, 1), holidays);
  if (!person || date > yesterday) return null;
  return { personId: person.personId, date };
}

/** HR records the unexplained absence as loss of pay (left alone when the day was not absent). */
async function absenceToLossOfPay(
  ctx: StoryContext,
  tally: Tally,
  missed: { personId: string; date: string },
) {
  const [entry] = await ctx.db
    .select({ id: leaveLossOfPay.id })
    .from(leaveLossOfPay)
    .where(
      and(eq(leaveLossOfPay.personId, missed.personId), eq(leaveLossOfPay.workDate, missed.date)),
    );
  if (entry) return;
  ctx.clock.pin(ctx.clock.now);
  try {
    await ctx.as(HR, (s) =>
      convertAbsenceToLossOfPay(
        s,
        { ...missed, reason: 'Absent without notice; no leave applied for.' },
        { now: ctx.clock.now },
      ),
    );
    tally.add('loss of pay recorded');
  } catch (error) {
    // A day recorded on an earlier release (not absent then) stays as it is.
    if ((error as { code?: string }).code !== 'errors.leave.notAbsent') throw error;
  }
}

/**
 * The week of the person who stopped coming and came back (the absence chapter). Left as they are
 * on a site that had already run the month and punched them.
 */
async function weekAway(
  ctx: StoryContext,
  team: readonly { personId: string; fullName: string }[],
  month: string,
  holidays: Set<string>,
): Promise<{ personId: string; dates: string[] } | null> {
  const who = team.find((t) => t.fullName === CAME_BACK);
  if (!who) return null;
  const dates = daysAway(month, (d) => isWorkingDay(d, holidays));
  const punched = await punchedDays(ctx, [who.personId], dates[0]!);
  if (dates.some((d) => punched.has(`${who.personId}:${d}`))) return null;
  return { personId: who.personId, dates };
}

/** Days covered by leave that is approved or still waiting (no punches are made on them). */
async function leaveDays(ctx: StoryContext, from: string, to: string): Promise<Set<string>> {
  const rows = await ctx.db
    .select({
      personId: leaveRequests.personId,
      from: leaveRequests.fromDate,
      to: leaveRequests.toDate,
    })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, ctx.orgId),
        sql`${leaveRequests.status} in ('pending', 'approved')`,
        lte(leaveRequests.fromDate, to),
        gte(leaveRequests.toDate, from),
      ),
    );
  const out = new Set<string>();
  for (const r of rows) for (const d of eachDay(r.from, r.to)) out.add(`${r.personId}:${d}`);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Punches

interface Employed {
  personId: string;
  startDate: string;
  endDate: string | null;
  site: boolean;
  fullName: string;
}

async function employed(ctx: StoryContext, from: string, to: string): Promise<Employed[]> {
  const rows = await ctx.db
    .select({
      personId: employments.personId,
      startDate: employments.startDate,
      endDate: employments.endDate,
      kind: locations.kind,
      fullName: people.fullName,
    })
    .from(employments)
    .innerJoin(people, eq(people.id, employments.personId))
    .innerJoin(
      positionVersions,
      and(
        eq(positionVersions.positionId, employments.positionId),
        lte(positionVersions.effectiveFrom, to),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, to)),
      ),
    )
    .leftJoin(locations, eq(locations.id, positionVersions.locationId))
    .where(
      and(
        eq(employments.orgId, ctx.orgId),
        lte(employments.startDate, to),
        or(isNull(employments.endDate), gte(employments.endDate, from)),
      ),
    );
  const seen = new Map<string, Employed>();
  for (const r of rows)
    seen.set(r.personId, {
      personId: r.personId,
      startDate: r.startDate,
      endDate: r.endDate,
      site: r.kind === 'project_site',
      fullName: r.fullName,
    });
  return [...seen.values()];
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

interface Special {
  /** person:date → what happens that day instead of an ordinary day. */
  days: Map<string, 'absent' | 'in_only' | 'sunday' | 'late' | 'told' | 'long' | 'duty'>;
}

async function punchDays(
  ctx: StoryContext,
  tally: Tally,
  team: Employed[],
  days: string[],
  holidays: Set<string>,
  leave: Set<string>,
  special: Special,
): Promise<void> {
  if (days.length === 0) return;
  // A day that already has a story punch or a correction is never touched again (a later run only adds days).
  const touched = new Set<string>();
  const first = ctx.clock.at(days[0]!, '00:00');
  const last = ctx.clock.at(addDays(days.at(-1)!, 1), '06:00');
  for (const row of await ctx.db
    .select({ personId: attendancePunches.personId, at: attendancePunches.punchedAt })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, ctx.orgId),
        like(attendancePunches.idempotencyKey, `${PUNCH_KEY}%`),
        gte(attendancePunches.punchedAt, first),
        lte(attendancePunches.punchedAt, last),
      ),
    ))
    touched.add(`${row.personId}:${businessDateOf(row.at, ctx.clock.timeZone)}`);
  for (const row of await ctx.db
    .select({
      personId: attendanceRegularisations.personId,
      date: attendanceRegularisations.workDate,
    })
    .from(attendanceRegularisations)
    .where(
      and(
        eq(attendanceRegularisations.orgId, ctx.orgId),
        gte(attendanceRegularisations.workDate, days[0]!),
        lte(attendanceRegularisations.workDate, days.at(-1)!),
      ),
    ))
    touched.add(`${row.personId}:${row.date}`);
  for (const person of team) {
    const rows: (typeof attendancePunches.$inferInsert)[] = [];
    for (const date of days) {
      if (date < person.startDate || (person.endDate && date > person.endDate)) continue;
      const key = `${person.personId}:${date}`;
      if (touched.has(key)) continue;
      const what = special.days.get(key);
      // `told`: the day's punches are written with where they were made (field-day.ts).
      if (what === 'absent' || what === 'told' || leave.has(key)) continue;
      if (!isWorkingDay(date, holidays) && what !== 'sunday' && what !== 'duty') continue;
      // Picked by name, not by id: ids are new in every database, and the story is to be the same in all.
      const h = hashOf(`${person.fullName}:${date}`);
      // An ordinary day starts inside the shortest grace of any grade. Besides the planned cases, a
      // late morning falls only on two days of a month, which the allowance covers.
      const late =
        what === 'late' ||
        (!LATE_NAMES.has(person.fullName) && /-(06|20)$/.test(date) && h % 3 === 0);
      // `duty` and `long`: the days of approved extra work (overtime.ts).
      const inAt =
        what === 'sunday' ? 600 : what === 'duty' ? 540 : late ? 575 + (h % 20) : 535 + (h % 15);
      // Now and then a long day (a deadline or a site visit running late): the overtime screens show it.
      const long = h % 9 === 0;
      const outAt =
        what === 'sunday'
          ? 930
          : what === 'duty'
            ? 1050
            : what === 'long' || long
              ? 1230 + (h % 30)
              : 1080 + (h % 45);
      const kind =
        what === 'sunday' || what === 'duty' || what === 'long'
          ? 'office'
          : !person.site && h % 23 === 0
            ? 'wfh'
            : !person.site && h % 29 === 0
              ? 'on_duty'
              : 'office';
      const punches: ['in' | 'out', number][] =
        what === 'in_only'
          ? [['in', inAt]]
          : [
              ['in', inAt],
              ['out', outAt],
            ];
      for (const [direction, minutes] of punches)
        rows.push({
          orgId: ctx.orgId,
          personId: person.personId,
          punchedAt: ctx.clock.at(date, hhmm(minutes)),
          direction,
          kind,
          source: 'web',
          idempotencyKey: `${PUNCH_KEY}${date}:${direction}`,
        });
    }
    if (rows.length === 0) continue;
    const added = await ctx.db
      .insert(attendancePunches)
      .values(rows)
      .onConflictDoNothing()
      .returning({ id: attendancePunches.id });
    tally.add('punches added', added.length);
  }
}

// ---------------------------------------------------------------------------------------------
// Corrections

interface CorrectionPlan {
  month: number | 'current';
  who: string;
  kind: 'missed_punch' | 'wfh';
  day: number;
  outcome: 'approved' | 'rejected' | 'pending';
  reason: string;
}

const CORRECTIONS: CorrectionPlan[] = [
  {
    month: 2,
    who: 'interviewer',
    kind: 'missed_punch',
    day: 10,
    outcome: 'approved',
    reason: 'Forgot to check out after the design review',
  },
  {
    month: 2,
    who: 'hrexec',
    kind: 'wfh',
    day: 22,
    outcome: 'rejected',
    reason: 'Worked from home on the joining letters',
  },
  {
    month: 'current',
    who: 'employee',
    kind: 'missed_punch',
    day: -1,
    outcome: 'pending',
    reason: 'Phone battery died before checking out',
  },
];

function correctionDate(
  ctx: StoryContext,
  plan: CorrectionPlan,
  month: string,
  holidays: Set<string>,
) {
  if (plan.month === 'current') {
    let d = ctx.clock.yesterday;
    while (!isWorkingDay(d, holidays)) d = addDays(d, -1);
    return d;
  }
  return workingOnOrAfter(dayInMonth(month, plan.day), holidays);
}

async function corrections(
  ctx: StoryContext,
  tally: Tally,
  plans: CorrectionPlan[],
  month: string,
  holidays: Set<string>,
  places: Places,
) {
  for (const plan of plans) {
    const personId = places.personOf.get(plan.who);
    if (!personId) continue;
    const date = correctionDate(ctx, plan, month, holidays);
    if (
      date < `${month}-01` &&
      plan.month === 'current' &&
      date < ctx.clock.yesterday.slice(0, 8) + '01'
    )
      continue;
    const [existing] = await ctx.db
      .select({ id: attendanceRegularisations.id })
      .from(attendanceRegularisations)
      .where(
        and(
          eq(attendanceRegularisations.personId, personId),
          eq(attendanceRegularisations.workDate, date),
        ),
      );
    if (existing) {
      tally.add('corrections kept');
      continue;
    }
    const asked =
      plan.month === 'current' ? ctx.clock.now : ctx.clock.at(addDays(date, 1), '10:00');
    ctx.clock.pin(asked);
    await part(tally, `correction of ${plan.who} on ${date}`, async () => {
      const row = await ctx.as(plan.who, (s) =>
        requestRegularisation(
          s,
          {
            workDate: date,
            kind: plan.kind,
            ...(plan.kind === 'missed_punch'
              ? { requestedOut: ctx.clock.at(date, '18:10').toISOString() }
              : {}),
            reason: plan.reason,
          },
          { now: asked },
        ),
      );
      tally.add('corrections added');
      if (plan.outcome === 'pending') return;
      const decided = new Date(asked.getTime() + 3 * 3600_000);
      ctx.clock.pin(decided);
      const approval = await ctx.requestOf(REGULARISATION_ENTITY, row.id);
      if (!approval) return;
      if (plan.outcome === 'approved')
        await ctx.approve(approval.id, MANAGER_OF[plan.who]!, decided);
      else
        await ctx.reject(
          approval.id,
          MANAGER_OF[plan.who]!,
          decided,
          'No work from home was agreed for that day.',
        );
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Closing a period

/** Decides what the story left waiting inside a period that is now behind today (its own requests). */
/**
 * Decides what the story itself left waiting inside a period that is now behind today: its own leave
 * (the plan's reasons, its own people), its own corrections (the plan's reasons) and the Sunday claim
 * of its own employee. Returns how many other requests (a visitor's) are still open in the period:
 * those are never decided by the story, and the period then waits for HR on the site.
 */
async function settleWaiting(
  ctx: StoryContext,
  tally: Tally,
  from: string,
  to: string,
  at: Date,
  places: Places,
): Promise<number> {
  const leaveReasons = new Set([...LEAVE_PLAN, ...OUT_PLANS].map((p) => p.reason));
  const correctionReasons = new Set(CORRECTIONS.map((c) => c.reason));
  const ours = new Set(places.personOf.values());
  const sameer = places.personOf.get('employee');
  const claims = await ctx.db
    .select({ id: attendanceHolidayClaims.id, personId: attendanceHolidayClaims.personId })
    .from(attendanceHolidayClaims)
    .where(
      and(
        eq(attendanceHolidayClaims.orgId, ctx.orgId),
        eq(attendanceHolidayClaims.status, 'pending'),
        gte(attendanceHolidayClaims.workDate, from),
        lte(attendanceHolidayClaims.workDate, to),
      ),
    );
  const regs = await ctx.db
    .select({
      id: attendanceRegularisations.id,
      personId: attendanceRegularisations.personId,
      reason: attendanceRegularisations.reason,
    })
    .from(attendanceRegularisations)
    .where(
      and(
        eq(attendanceRegularisations.orgId, ctx.orgId),
        eq(attendanceRegularisations.status, 'pending'),
        gte(attendanceRegularisations.workDate, from),
        lte(attendanceRegularisations.workDate, to),
      ),
    );
  const leave = await ctx.db
    .select({
      id: leaveRequests.id,
      personId: leaveRequests.personId,
      reason: leaveRequests.reason,
    })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, ctx.orgId),
        eq(leaveRequests.status, 'pending'),
        lte(leaveRequests.fromDate, to),
        gte(leaveRequests.toDate, from),
      ),
    );
  const mine = {
    [HOLIDAY_WORK_ENTITY]: claims.filter((c) => c.personId === sameer),
    [REGULARISATION_ENTITY]: regs.filter(
      (r) => ours.has(r.personId) && correctionReasons.has(r.reason),
    ),
    [REQUEST_ENTITY]: leave.filter((r) => ours.has(r.personId) && leaveReasons.has(r.reason)),
  };
  const others =
    claims.length +
    regs.length +
    leave.length -
    (mine[HOLIDAY_WORK_ENTITY].length +
      mine[REGULARISATION_ENTITY].length +
      mine[REQUEST_ENTITY].length);
  const managers = ['manager', 'director', HR, HR_CHECKER, 'hrexec'];
  for (const [entityType, rows] of Object.entries(mine)) {
    for (const row of rows) {
      await ctx.approveAll(entityType, row.id, managers, at);
      tally.add('waiting items decided');
    }
  }
  // The overtime the story left waiting (its own people's, sent by HR): its approvers decide it.
  const storyIds = await overtimePeople(ctx);
  const overtime = await ctx.db
    .select({ id: periodCloseOvertime.id, personId: periodCloseOvertime.personId })
    .from(periodCloseOvertime)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseOvertime.periodId))
    .where(
      and(
        eq(periodCloseOvertime.orgId, ctx.orgId),
        lte(periodClosePeriods.fromDate, to),
        gte(periodClosePeriods.toDate, from),
        overtimeWaits,
      ),
    );
  for (const row of overtime.filter((o) => storyIds.has(o.personId))) {
    await ctx.approveAll(OVERTIME_ENTITY, row.id, ['manager', 'director', HR_CHECKER], at);
    tally.add('waiting items decided');
  }
  return others + (await settleExtraWork(ctx, tally, { from, to }, at));
}

async function closePeriod(
  ctx: StoryContext,
  tally: Tally,
  entity: { id: string; code: string },
  month: string,
  line: Timeline,
  on: string,
): Promise<void> {
  const { from } = line.period(month);
  const at = notAfterNow(ctx, ctx.clock.at(on, '11:00'));
  ctx.clock.pin(at);
  const [period] = await ctx.as(HR, (s) =>
    periodsFor(s, { legalEntityId: entity.id, from, to: from }),
  );
  if (!period) throw new Error(`no attendance period for ${entity.code} ${month}`);
  if (period.status === 'closed') {
    tally.add('periods kept');
    return;
  }
  const [open] = await ctx.db
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, ctx.orgId),
        eq(approvalRequests.entityType, CLOSE_ENTITY),
        eq(approvalRequests.status, 'pending'),
        sql`${approvalRequests.entityId} in (select id from period_close_requests where period_id = ${period.id})`,
      ),
    );
  if (open) {
    // A close request is waiting: decided only when the story made it (its note); a visitor's waits.
    const [mine] = await ctx.db
      .select({ note: periodCloseRequests.reason })
      .from(periodCloseRequests)
      .where(eq(periodCloseRequests.id, open.entityId));
    if (mine?.note !== CLOSE_NOTE) {
      tally.note(
        `the ${entity.code} attendance of ${month} waits for the close request HR opened on the site`,
      );
      return;
    }
  }
  // HR decides the late-arrival deductions of the period first: the close holds for them.
  await decideLateArrivals(ctx, tally, period.id, at);
  if (!open) {
    // HR turns the days nobody explained into loss of pay.
    await ctx.as(HR, (s) =>
      convertRemainingAbsences(
        s,
        { periodId: period.id, reason: 'Absent without leave or a correction.' },
        { now: at },
      ),
    );
    for (let round = 0; round < 12; round += 1) {
      const overview = await ctx.as(HR, (s) =>
        lineOverview(s, { periodId: period.id }, { now: at }),
      );
      if (overview.allConfirmed) break;
      const next =
        overview.stuckAt.length > 0
          ? overview.stuckAt
          : overview.groups.filter((g) => g.state !== 'confirmed' && g.total > 0).map((g) => g.key);
      if (next.length === 0) break;
      for (const key of next) {
        const group = overview.groups.find((g) => g.key === key);
        if (key === 'hr' || !group?.managerPersonId) {
          await ctx
            .as(HR, (s) => signOff(s, { periodId: period.id, groupKey: 'hr' }, { now: at }))
            .catch((error: { code?: string }) => {
              if (error.code !== 'errors.periodClose.nothingToConfirm') throw error;
              return ctx.as(HR_CHECKER, (s) =>
                signOff(s, { periodId: period.id, groupKey: 'hr' }, { now: at }),
              );
            });
          continue;
        }
        const [manager] = await ctx.db
          .select({ userId: people.userId })
          .from(people)
          .where(eq(people.id, group.managerPersonId));
        // The manager confirms their own team when their role lets them (period.verify.team); a
        // manager who signs in under another role (the director, HR) is confirmed for by HR.
        let signed = false;
        if (manager?.userId && overview.stuckAt.includes(key)) {
          signed = await ctx
            .asUser(manager.userId, (s) => signOff(s, { periodId: period.id }, { now: at }))
            .then(
              () => true,
              (error: { code?: string }) => {
                if (error.code === 'errors.core.accessDenied') return false;
                throw error;
              },
            );
        }
        if (!signed) {
          // HR confirms for the manager; the second HR person does when the first is the one left
          // unconfirmed in that group (nobody confirms their own days).
          await ctx.as(HR_CHECKER, (s) =>
            signOff(
              s,
              {
                periodId: period.id,
                groupKey: key,
                reason: 'Confirmed for the manager, who was on site.',
              },
              { now: at },
            ),
          );
        }
      }
    }
    tally.add('sign-offs made');
    const request = await ctx.as(HR, (s) =>
      prepareClose(s, { periodId: period.id, note: CLOSE_NOTE }, { now: at }),
    );
    const approval = await ctx.requestOf(CLOSE_ENTITY, request.id);
    if (approval) await ctx.approve(approval.id, HR_CHECKER, at);
  } else {
    await ctx.approve(open.id, HR_CHECKER, at);
  }
  tally.add('periods closed');
}

// ---------------------------------------------------------------------------------------------

export const timeChapter: Chapter = {
  key: 'time',
  // A deliberate guess: overtime classes, extra work and registers, and the week of loss of pay. To be
  // set from GitHub's printed count.
  statementBudget: 29_500,
  dependsOn: ['people', 'exits'],
  order: [
    'day codes saved',
    'periods closed',
    'periods kept',
    'late deductions confirmed',
    'late deductions waived',
    'punches added',
    'check-ins added',
    'leave requests added',
    'corrections added',
  ],
  async run(ctx, tally) {
    registerLeaveSeams();
    const line = await timeline(ctx);
    await ensureCalendars(ctx, tally, line);
    await saveDemoCodes(ctx, tally);
    const holidays = await fixedHolidays(ctx);
    const places = await logins(ctx);
    const away = await awayOn(ctx);
    await tally.timed('overtime', () => ensureOvertimeSetup(ctx, tally, line, places));
    let closingWaits = false;
    let accruedOnce = false;
    for (const month of line.months) {
      const index = monthIndex(line, month);
      const isCurrent = month === line.current;
      const { from, to } = line.period(month);
      // Leave, the variety of the month and its punches up to yesterday.
      // Accrual runs (as the leave job would) only before the story applies for leave, so a later
      // release that applies for none writes nothing, not even an empty accrual entry.
      let accrued = false;
      const accrueFirst = async () => {
        if (accrued) return;
        accrued = true;
        // The first time from the beginning; later months of the same run from their own start.
        const since = accruedOnce ? addDays(from, -31) : undefined;
        await tally.timed('accrual', () =>
          accrue(ctx, line, isCurrent ? ctx.clock.yesterday : to, since),
        );
        accruedOnce = true;
      };
      const leavePlans = LEAVE_PLAN.filter((p) =>
        isCurrent ? p.month === 'current' && index === HISTORY_INDEX : p.month === index,
      );
      await leaveOfMonth(ctx, tally, leavePlans, month, holidays, places, accrueFirst);
      if (index === 2) {
        const on = workingOnOrAfter(dayInMonth(month, 12), holidays);
        await takeCompOff(ctx, tally, places, { from, on });
      }
      const taken = await leaveDays(ctx, from, to);
      const lastDay = isCurrent || to >= ctx.today ? ctx.clock.yesterday : to;
      if (lastDay < from) continue;
      const days = eachDay(from, lastDay);
      // Only the story's own people get days; someone a visitor added is theirs to record.
      const storyIds = await storyPersonIds(ctx, [...CAST.map((m) => m.name), ...JOINER_NAMES]);
      const everyone = await employed(ctx, from, lastDay);
      const team = everyone.filter((t) => storyIds.has(t.personId));
      const strangers = everyone.length - team.length;
      const special: Special = { days: new Map() };
      // This month's unexplained absence (one a month), turned into loss of pay by HR below.
      const missed = isCurrent ? monthsAbsence(month, holidays, team, ctx.clock.yesterday) : null;
      if (missed) special.days.set(`${missed.personId}:${missed.date}`, 'absent');
      for (const absence of ABSENCES.filter((a) => a.month === index)) {
        const person = team.find((t) => t.fullName === absence.name);
        if (person)
          special.days.set(
            `${person.personId}:${workingOnOrAfter(dayInMonth(month, absence.day), holidays)}`,
            'absent',
          );
      }
      const week = index === CAME_BACK_MONTH ? await weekAway(ctx, team, month, holidays) : null;
      for (const date of week?.dates ?? []) special.days.set(`${week!.personId}:${date}`, 'absent');
      // The person who stops coming (the absence chapter): no punch from then on.
      const gone = team.find((t) => t.fullName === STOPPED_COMING);
      if (gone)
        for (const date of days)
          if (away(date)) special.days.set(`${gone.personId}:${date}`, 'absent');
      for (const planned of LATE_CASES.filter((x) => x.month === index)) {
        const person = team.find((t) => t.fullName === planned.name);
        if (!person) continue;
        let date = dayInMonth(month, 3);
        for (let n = 0; n < planned.days; n += 1) {
          date = workingOnOrAfter(date, holidays);
          special.days.set(`${person.personId}:${date}`, 'late');
          date = addDays(date, 1);
        }
      }
      const correctionPlans = CORRECTIONS.filter((c) =>
        isCurrent ? c.month === 'current' && index === HISTORY_INDEX : c.month === index,
      );
      for (const plan of correctionPlans) {
        const personId = places.personOf.get(plan.who);
        if (!personId) continue;
        const date = correctionDate(ctx, plan, month, holidays);
        special.days.set(
          `${personId}:${date}`,
          plan.kind === 'missed_punch' ? 'in_only' : 'absent',
        );
      }
      if (index === 1) {
        const sameer = places.personOf.get('employee');
        const sunday = eachDay(`${month}-01`, `${month}-07`).find((d) => weekday(d) === 0);
        if (sameer && sunday) special.days.set(`${sameer}:${sunday}`, 'sunday');
      }
      // The latest working day both are at work shows where attendance happened, once.
      const [duty, outside] = FIELD_PEOPLE.map((name) => team.find((t) => t.fullName === name));
      let told: string | undefined;
      if (isCurrent && duty && outside && !(await fieldDayTold(ctx))) {
        const punched = await punchedDays(ctx, [duty.personId, outside.personId], from);
        told = [...days]
          .reverse()
          .find(
            (d) =>
              isWorkingDay(d, holidays) &&
              [duty, outside].every(
                (p) =>
                  d >= p.startDate &&
                  (!p.endDate || d <= p.endDate) &&
                  !punched.has(`${p.personId}:${d}`) &&
                  !taken.has(`${p.personId}:${d}`) &&
                  !special.days.has(`${p.personId}:${d}`),
              ),
          );
        if (told)
          for (const person of [duty, outside])
            special.days.set(`${person.personId}:${told}`, 'told');
      }
      // Extra work is asked and approved before its days are worked.
      await tally.timed('overtime', () =>
        extraWork(ctx, tally, {
          index,
          from,
          to,
          days,
          working: (date) => isWorkingDay(date, holidays),
          taken,
          special: special.days,
          places,
        }),
      );
      ctx.clock.pin(ctx.clock.now);
      await tally.timed('punches', () =>
        punchDays(ctx, tally, team, days, holidays, taken, special),
      );
      if (told) {
        const date = told;
        await tally.timed('punches', () =>
          tellFieldDay(ctx, tally, date, { duty: duty!.personId, outside: outside!.personId }),
        );
      }
      const computedAt =
        isCurrent || to >= ctx.today ? ctx.clock.now : ctx.clock.at(addDays(to, 1), '06:00');
      ctx.clock.pin(computedAt);
      await tally.timed('days worked out', () =>
        ctx.asSystem((s) =>
          recomputeDays(s, {
            personIds: team.map((t) => t.personId),
            from,
            to: lastDay,
            now: computedAt,
          }),
        ),
      );
      await tally.timed('overtime', () =>
        claimsOfExtraWork(ctx, tally, places, { from, to }, computedAt),
      );
      if (isCurrent)
        await tally.timed('overtime', () =>
          requestStates(ctx, tally, places, {
            from,
            working: (date) => isWorkingDay(date, holidays),
          }),
        );
      await corrections(ctx, tally, correctionPlans, month, holidays, places);
      // Before the month closes, so its pay run takes the days like any other loss of pay.
      for (const date of week?.dates ?? [])
        await part(tally, `the loss of pay of ${date}`, () =>
          absenceToLossOfPay(ctx, tally, { personId: week!.personId, date }),
        );
      if (missed) {
        await part(tally, `the loss of pay of ${month}`, () =>
          absenceToLossOfPay(ctx, tally, missed),
        );
      }
      // The Sunday worked: the manager approves the claim; the leave job credits the comp-off.
      if (index === 1) {
        const claimAt = ctx.clock.at(addDays(`${month}-07`, 1), '12:00');
        const sameer = places.personOf.get('employee');
        const [claim] = sameer
          ? await ctx.db
              .select({ id: attendanceHolidayClaims.id, status: attendanceHolidayClaims.status })
              .from(attendanceHolidayClaims)
              .where(
                and(
                  eq(attendanceHolidayClaims.personId, sameer),
                  gte(attendanceHolidayClaims.workDate, `${month}-01`),
                  lte(attendanceHolidayClaims.workDate, `${month}-07`),
                ),
              )
          : [];
        if (claim?.status === 'pending') {
          const approval = await ctx.requestOf(HOLIDAY_WORK_ENTITY, claim.id);
          if (approval?.status === 'pending') {
            ctx.clock.pin(claimAt);
            await ctx.approve(approval.id, 'manager', claimAt);
            tally.add('comp-offs earned');
          }
        }
      }
      const plan = periodPlan(month, line.startDay, ctx.today, (d) => isWorkingDay(d, holidays));
      if (plan.overtimeOn && !closingWaits) {
        const at = notAfterNow(ctx, ctx.clock.at(plan.overtimeOn, '10:00'));
        // The period's overtime, worked out by HR once it has ended, before it is checked.
        await tally.timed('overtime', () =>
          part(tally, `the overtime of ${month}`, () => overtimeOf(ctx, tally, line, to, at)),
        );
        // Checked and closed from the third day after its end (a release on the 26th or 27th leaves
        // the period that just ended open, as HR would).
        if (!plan.closeOn) continue;
        const open = await settleWaiting(ctx, tally, from, to, at, places);
        if (open > 0 || strangers > 0) {
          // What a visitor left (their requests, people the story does not record) is never pushed
          // through: this period and the later ones wait for HR on the site.
          tally.note(
            `attendance from ${month} waits for HR: ${open > 0 ? `${open} requests` : ''}${open > 0 && strangers > 0 ? ' and ' : ''}${strangers > 0 ? `${strangers} people the story did not add` : ''} are in the period`,
          );
          closingWaits = true;
          continue;
        }
        if (index === 2 || to >= addDays(ctx.today, -40)) {
          // Recompute once more after the decisions so the days the period closes are final.
          ctx.clock.pin(at);
          await tally.timed('days worked out', () =>
            ctx.asSystem((s) =>
              recomputeDays(s, { personIds: team.map((t) => t.personId), from, to, now: at }),
            ),
          );
        }
        await tally.timed('overtime', () => verifyRegisters(ctx, tally, line, to, at));
        // Hours are logged while the period's days are still open (WP-23).
        await tally.timed('timesheets', () => logWeeks(ctx, tally, { from, to }));
        for (const entity of line.entities) {
          await tally.timed('closing', () =>
            closePeriod(ctx, tally, entity, month, line, plan.closeOn!),
          );
        }
      }
    }
    await outToday(ctx, tally, holidays, places);
    await tally.timed('overtime', () =>
      part(tally, 'the overtime of the open period', () =>
        overtimeOf(ctx, tally, line, ctx.clock.yesterday, ctx.clock.now),
      ),
    );
    ctx.clock.pin(ctx.clock.now);
    await runCompOffJob(ctx.db, { now: ctx.clock.now });
  },
};

/** An instant of the story, never later than its now (a release on the day itself acts at once). */
function notAfterNow(ctx: StoryContext, at: Date): Date {
  return at < ctx.clock.now ? at : ctx.clock.now;
}

/** The note of the story's own close requests: how a later run tells them from a visitor's. */
const CLOSE_NOTE = 'Checked by HR: every team confirmed, nothing left open.';

/** Index of today's month on the first run (the history is three months): its plans are made then. */
const HISTORY_INDEX = 3;
