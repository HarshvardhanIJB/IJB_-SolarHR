import { and, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  attendanceDutyRequests,
  attendanceHolidayClaims,
  attendanceRestDays,
  companyChangeRequests,
  leaveRequests,
  leaveTypes,
  periodCloseRegisterVerifications,
  personOvertimeClasses,
} from '@solarhr/db';
import {
  COMPANY_APPROVAL_ENTITY,
  companyToday,
  DEFAULT_OVERTIME_RULES,
  overtimeDefaultOn,
  proposeOvertimeDefault,
  approveRequest,
  rejectRequest,
  sendBackRequest,
  withdrawRequest,
} from '@solarhr/core';
import {
  answerDutyProposal,
  closeSentBackDuty,
  DUTY_REQUEST_ENTITY,
  giveRestDay,
  HOLIDAY_WORK_ENTITY,
  proposeDuty,
  requestDuty,
  restDays,
} from '@solarhr/module-attendance';
import { applyForLeave, REQUEST_ENTITY, runCompOffJob } from '@solarhr/module-leave';
import {
  OVERTIME_CLASS_ENTITY,
  overtimeClassesOn,
  proposeOvertimeClass,
} from '@solarhr/module-people';
import { overtimeRegister, periodsFor, verifyOvertimeRegister } from '@solarhr/module-period-close';
import { addDays, weekday } from '../clock';
import type { StoryContext, Tally } from '../context';
import type { Timeline } from '../timeline';
import { HR, HR_CHECKER, part } from './shared';

/*
 * Overtime, told inside the time chapter so that each month's extra work is approved before the month
 * is closed and paid. Two people are eligible (their overtime is paid, at not less than the statutory
 * figure: the demo company has that floor switched on) and two exempt (comp off for approved work on a
 * day off). Each is someone with a demo sign-in, because a request is the worker's own.
 *
 * Raw insert: the company's choices only, dated from the story's first month (the set-up service dates
 * a change from the day it is approved, which is after the months the story closes).
 */

/** Logins: the interviewer (L5) and IT support (L7). */
const ELIGIBLE = ['interviewer', 'itsupport'] as const;
/** Logins: the office administrator (L4) and the payroll executive (L6). */
const EXEMPT = ['officeadmin', 'payrollexec'] as const;

const MANAGERS = ['manager', 'director', HR_CHECKER, HR];

const REASON = {
  daily: 'Recruitment drive: interviews into the evening',
  server: 'Server move after office hours',
  sunday: 'Plant monitoring system cut-over on Sunday',
  audit: 'Year-end file audit on Sunday',
  payroll: 'Payroll data check on Sunday',
  waiting: 'Campus hiring calls in the evening',
  turnedDown: 'Extra hours to clear the interview backlog',
  moreDetail: 'Evening panel for the site engineers',
  takenBack: 'Offer letters after hours',
  proposed: 'Careers page go-live support',
  declined: 'Saturday walk-in interviews',
  late: 'Stayed to finish the shortlist',
  compOff: 'Using my compensatory off',
} as const;

/** The reasons the story raises extra work with: what it may decide later without a visitor. */
const STORY_REASONS: ReadonlySet<string> = new Set(Object.values(REASON));

/** The demo logins' people, as the time chapter already knows them. */
export interface ExtraPlaces {
  personOf: Map<string, string>;
}

/** A month as the time chapter is about to punch it. */
export interface ExtraMonth {
  index: number;
  from: string;
  to: string;
  days: readonly string[];
  working(date: string): boolean;
  taken: ReadonlySet<string>;
  special: Map<string, 'absent' | 'in_only' | 'sunday' | 'late' | 'told' | 'long' | 'duty'>;
  places: ExtraPlaces;
}

const notAfterNow = (ctx: StoryContext, at: Date) => (at < ctx.clock.now ? at : ctx.clock.now);

/** The company's choices, the default for joiners and the four classes, each set once. */
export async function ensureOvertimeSetup(
  ctx: StoryContext,
  tally: Tally,
  line: Timeline,
  places: ExtraPlaces,
) {
  const start = line.period(line.months[0]!).from;
  const [chosen] = await ctx.db
    .select({ id: companyChangeRequests.id })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, ctx.orgId),
        eq(companyChangeRequests.subject, 'setting'),
        sql`${companyChangeRequests.payload} ? 'overtimeRules'`,
      ),
    )
    .limit(1);
  if (!chosen) {
    const [row] = await ctx.db
      .insert(companyChangeRequests)
      .values({
        orgId: ctx.orgId,
        subject: 'setting',
        kind: 'update',
        label: 'Overtime rules',
        payload: { overtimeRules: { ...DEFAULT_OVERTIME_RULES, statutoryFloor: true } },
        effectiveOn: start,
        createdBy: await ctx.userId(HR),
      })
      .returning({ id: companyChangeRequests.id });
    await ctx.db
      .update(companyChangeRequests)
      .set({
        status: 'approved',
        decidedAt: ctx.clock.now,
        decidedBy: await ctx.userId(HR_CHECKER),
      })
      .where(eq(companyChangeRequests.id, row!.id));
    tally.add('overtime choices made');
  }
  await part(tally, 'the overtime class of new joiners', async () => {
    const current = await ctx.asSystem(async (s) =>
      overtimeDefaultOn(s.tx, ctx.orgId, await companyToday(s.tx, ctx.orgId)),
    );
    if (current) return;
    const proposed = await ctx.as(HR, (s) => proposeOvertimeDefault(s, { value: 'exempt' }));
    await ctx.approveAll(
      COMPANY_APPROVAL_ENTITY,
      proposed.request.id,
      [HR_CHECKER, 'director'],
      ctx.clock.now,
    );
  });
  for (const key of [...ELIGIBLE, ...EXEMPT]) {
    const personId = places.personOf.get(key);
    if (!personId) continue;
    const [has] = await ctx.db
      .select({ id: personOvertimeClasses.id })
      .from(personOvertimeClasses)
      .where(eq(personOvertimeClasses.personId, personId))
      .limit(1);
    if (has) continue;
    await part(tally, `the overtime class of ${key}`, async () => {
      const proposal = {
        personId,
        overtimeClass: (ELIGIBLE as readonly string[]).includes(key)
          ? ('eligible' as const)
          : ('exempt' as const),
        reason: 'Duties checked against the job description.',
      };
      // From the story's first month; where days are already worked there, from the next one.
      const made = await ctx
        .as(HR, (s) => proposeOvertimeClass(s, { ...proposal, from: start }))
        .catch((error: { code?: string }) => {
          if (error.code !== 'errors.people.classStart') throw error;
          return ctx.as(HR, (s) => proposeOvertimeClass(s, proposal));
        });
      await ctx.approveAll(OVERTIME_CLASS_ENTITY, made.id, [HR_CHECKER, 'director'], ctx.clock.now);
      tally.add('overtime classes set');
    });
  }
}

/** Whether extra work can still be asked for a day: a class then, and nothing asked already. */
async function mayAsk(ctx: StoryContext, personId: string, date: string): Promise<boolean> {
  const [asked] = await ctx.db
    .select({ id: attendanceDutyRequests.id })
    .from(attendanceDutyRequests)
    .where(
      and(eq(attendanceDutyRequests.personId, personId), eq(attendanceDutyRequests.workDate, date)),
    )
    .limit(1);
  if (asked) return false;
  return ctx.asSystem(async (s) =>
    (await overtimeClassesOn(s.tx, ctx.orgId, [personId], date)).has(personId),
  );
}

/** One request by the worker the day before, approved by their manager that evening. */
async function askAndApprove(
  ctx: StoryContext,
  tally: Tally,
  who: string,
  date: string,
  kind: 'overtime' | 'off_day',
  plannedMinutes: number,
  reason: string,
) {
  const asked = notAfterNow(ctx, ctx.clock.at(addDays(date, -1), '16:00'));
  const approved = notAfterNow(ctx, ctx.clock.at(addDays(date, -1), '18:00'));
  await part(tally, `the extra work of ${who} on ${date}`, async () => {
    ctx.clock.pin(asked);
    const row = await ctx
      .as(who, (s) =>
        requestDuty(s, { workDate: date, kind, plannedMinutes, reason }, { now: asked }),
      )
      // A month an earlier release already closed takes nothing new.
      .catch((error: { code?: string }) => {
        if (error.code === 'errors.attendance.dutyPeriodClosed') return null;
        throw error;
      });
    if (!row) return;
    ctx.clock.pin(approved);
    await ctx.approveAll(DUTY_REQUEST_ENTITY, row.id, MANAGERS, approved);
    tally.add('extra work approved');
  });
}

/**
 * The approved extra work of a month, asked before its days are punched: each day gets the punches to
 * match. The first month has a Sunday whose rest day falls overdue and one that becomes comp off; the
 * second a week that passes forty-eight hours (the weekly basis) and long weekdays (the daily basis),
 * and comp off to be used; the third a rest day given, another owed and comp off about to lapse.
 */
export async function extraWork(ctx: StoryContext, tally: Tally, month: ExtraMonth) {
  const { index, days, taken, special, places } = month;
  await keepRestDays(ctx, month);
  if (index > 2) return;
  const personOf = (key: string) => places.personOf.get(key);
  const free = (personId: string, date: string) =>
    !taken.has(`${personId}:${date}`) && !special.has(`${personId}:${date}`);
  const workdays = (personId: string) => days.filter((d) => month.working(d) && free(personId, d));
  const sundays = (personId: string) => days.filter((d) => weekday(d) === 0 && free(personId, d));

  const ask = async (
    key: string,
    date: string | undefined,
    mark: 'long' | 'duty',
    reason: string,
  ) => {
    const personId = personOf(key);
    if (!personId || !date || !(await mayAsk(ctx, personId, date))) return;
    special.set(`${personId}:${date}`, mark);
    await askAndApprove(
      ctx,
      tally,
      key,
      date,
      mark === 'long' ? 'overtime' : 'off_day',
      mark === 'long' ? 120 : 480,
      reason,
    );
  };

  const kiran = personOf('itsupport');
  const lakshmi = personOf('interviewer');
  const pallavi = personOf('officeadmin');
  const arjun = personOf('payrollexec');

  if (index === 0) {
    if (kiran) await ask('itsupport', sundays(kiran)[1], 'duty', REASON.sunday);
    if (pallavi) await ask('officeadmin', sundays(pallavi)[0], 'duty', REASON.audit);
  }
  if (index === 1) {
    // A Sunday with all six days after it at work: more than forty-eight hours in the week.
    if (kiran) {
      const week = sundays(kiran).find((s) =>
        [1, 2, 3, 4, 5, 6].every((n) => {
          const d = addDays(s, n);
          return days.includes(d) && month.working(d) && free(kiran, d);
        }),
      );
      await ask('itsupport', week, 'duty', REASON.sunday);
    }
    if (lakshmi)
      for (const n of [6, 7]) await ask('interviewer', workdays(lakshmi)[n], 'long', REASON.daily);
    if (arjun) await ask('payrollexec', sundays(arjun)[0], 'duty', REASON.payroll);
  }
  if (index === 2) {
    if (kiran) {
      await giveOwedRestDay(ctx, tally, month, kiran, workdays(kiran)[10]);
      await ask('itsupport', workdays(kiran)[4], 'long', REASON.server);
      await ask('itsupport', sundays(kiran)[2], 'duty', REASON.sunday);
    }
    if (lakshmi) await ask('interviewer', workdays(lakshmi)[5], 'long', REASON.daily);
    if (pallavi) await ask('officeadmin', sundays(pallavi)[0], 'duty', REASON.audit);
  }
}

/** A rest day already given is not punched by a later run. */
async function keepRestDays(ctx: StoryContext, month: ExtraMonth) {
  const ids = ELIGIBLE.flatMap((key) => month.places.personOf.get(key) ?? []);
  if (ids.length === 0) return;
  const given = await ctx.db
    .select({ personId: attendanceRestDays.personId, takenOn: attendanceRestDays.takenOn })
    .from(attendanceRestDays)
    .where(
      and(
        inArray(attendanceRestDays.personId, ids),
        gte(attendanceRestDays.takenOn, month.from),
        lte(attendanceRestDays.takenOn, month.to),
      ),
    );
  for (const day of given) month.special.set(`${day.personId}:${day.takenOn}`, 'absent');
}

/** HR gives the rest day owed for the month before's Sunday, on a day of this month. */
async function giveOwedRestDay(
  ctx: StoryContext,
  tally: Tally,
  month: ExtraMonth,
  personId: string,
  takenOn: string | undefined,
) {
  if (!takenOn) return;
  const now = notAfterNow(ctx, ctx.clock.at(addDays(month.from, 1), '11:00'));
  const owed = (await ctx.as(HR, (s) => restDays(s, { now }))).owed.filter(
    (o) => o.personId === personId && o.workedOn < month.from,
  );
  // The latest is given; the oldest is left to run past its window, as an overdue one.
  const latest = owed.length > 1 ? owed.at(-1) : undefined;
  if (!latest) return;
  await part(tally, `the rest day for ${latest.workedOn}`, async () => {
    ctx.clock.pin(now);
    month.special.set(`${personId}:${takenOn}`, 'absent');
    await ctx.as(HR, (s) =>
      giveRestDay(s, { personId, workedOn: latest.workedOn, takenOn }, { now }),
    );
    tally.add('rest days given');
  });
}

/** The payroll executive takes the comp off earned the month before, before this month is punched. */
export async function takeCompOff(
  ctx: StoryContext,
  tally: Tally,
  places: ExtraPlaces,
  days: { from: string; on: string },
) {
  const personId = places.personOf.get('payrollexec');
  if (!personId) return;
  const [asked] = await ctx.db
    .select({ id: leaveRequests.id })
    .from(leaveRequests)
    .where(and(eq(leaveRequests.personId, personId), eq(leaveRequests.reason, REASON.compOff)))
    .limit(1);
  if (asked) return;
  const [type] = await ctx.db
    .select({ id: leaveTypes.id })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, ctx.orgId), eq(leaveTypes.code, 'CO')));
  // Only once the comp off is there: earned on the month before's Sunday.
  const [earned] = await ctx.db
    .select({ id: attendanceHolidayClaims.id })
    .from(attendanceHolidayClaims)
    .where(
      and(
        eq(attendanceHolidayClaims.personId, personId),
        eq(attendanceHolidayClaims.status, 'approved'),
        lte(attendanceHolidayClaims.workDate, days.from),
      ),
    )
    .limit(1);
  if (!type || !earned) return;
  const at = notAfterNow(ctx, ctx.clock.at(addDays(days.on, -2), '10:00'));
  await part(tally, 'the comp off taken', async () => {
    ctx.clock.pin(at);
    const request = await ctx.as('payrollexec', (s) =>
      applyForLeave(
        s,
        {
          leaveTypeId: type.id,
          fromDate: days.on,
          toDate: days.on,
          startPortion: 'full',
          endPortion: 'full',
          reason: REASON.compOff,
        },
        { now: at },
      ),
    );
    await ctx.approveAll(REQUEST_ENTITY, request.id, MANAGERS, at);
    tally.add('comp off taken');
  });
}

/** The managers decide the holiday-work claims of the month's approved days off, and comp off is credited. */
export async function claimsOfExtraWork(
  ctx: StoryContext,
  tally: Tally,
  places: ExtraPlaces,
  days: { from: string; to: string },
  at: Date,
) {
  const ids = [...ELIGIBLE, ...EXEMPT].flatMap((key) => places.personOf.get(key) ?? []);
  if (ids.length === 0) return;
  const claims = await ctx.db
    .select({ id: attendanceHolidayClaims.id })
    .from(attendanceHolidayClaims)
    .where(
      and(
        inArray(attendanceHolidayClaims.personId, ids),
        eq(attendanceHolidayClaims.status, 'pending'),
        gte(attendanceHolidayClaims.workDate, days.from),
        lte(attendanceHolidayClaims.workDate, days.to),
      ),
    );
  if (claims.length === 0) return;
  ctx.clock.pin(at);
  for (const claim of claims) {
    await part(tally, 'a day-off claim of the extra work', async () => {
      await ctx.approveAll(HOLIDAY_WORK_ENTITY, claim.id, MANAGERS, at);
      tally.add('day-off claims approved');
    });
  }
  await runCompOffJob(ctx.db, { now: at });
}

/** The person the engine has asked to decide a request. */
async function approverOf(ctx: StoryContext, entityId: string) {
  const request = await ctx.requestOf(DUTY_REQUEST_ENTITY, entityId);
  if (!request) return null;
  const [assigned] = await ctx.db
    .select({ userId: approvalAssignments.approverId })
    .from(approvalAssignments)
    .where(
      and(eq(approvalAssignments.requestId, request.id), eq(approvalAssignments.status, 'pending')),
    )
    .limit(1);
  return assigned ? { requestId: request.id, userId: assigned.userId } : null;
}

/**
 * One request in each state on the open month, so every screen has one to show: waiting, turned down,
 * sent back, taken back, proposed by the manager and unanswered, refused by the worker, and one asked
 * after the work that waits for HR too. Where the month has a day already worked to ask after, that
 * one is the waiting one, and the one asked beforehand reads approved.
 */
export async function requestStates(
  ctx: StoryContext,
  tally: Tally,
  places: ExtraPlaces,
  days: { from: string; working(date: string): boolean },
) {
  const personId = places.personOf.get('interviewer');
  if (!personId) return;
  const told = await ctx.db
    .select({ reason: attendanceDutyRequests.reason })
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.personId, personId),
        gte(attendanceDutyRequests.workDate, days.from),
      ),
    );
  if (told.some((r) => r.reason === REASON.waiting)) return;
  const ahead: string[] = [];
  for (let d = addDays(ctx.today, 1); ahead.length < 6; d = addDays(d, 1))
    if (days.working(d)) ahead.push(d);
  let past = ctx.clock.yesterday;
  while (!days.working(past)) past = addDays(past, -1);
  const now = ctx.clock.now;
  ctx.clock.pin(now);
  const own = async (date: string, reason: string) => {
    if (!(await mayAsk(ctx, personId, date))) return null;
    return ctx.as('interviewer', (s) =>
      requestDuty(s, { workDate: date, kind: 'overtime', plannedMinutes: 120, reason }, { now }),
    );
  };
  const theirs = async (date: string, reason: string) => {
    if (!(await mayAsk(ctx, personId, date))) return null;
    return ctx.as('manager', (s) =>
      proposeDuty(
        s,
        { personId, workDate: date, kind: 'overtime', plannedMinutes: 120, reason },
        { now },
      ),
    );
  };
  await part(tally, 'the extra work in each state', async () => {
    const waiting = await own(ahead[0]!, REASON.waiting);
    const turnedDown = await own(ahead[1]!, REASON.turnedDown);
    const no = turnedDown && (await approverOf(ctx, turnedDown.id));
    if (no)
      await ctx.asUser(no.userId, (s) =>
        rejectRequest(s, no.requestId, { comment: 'It can wait for Monday.' }, { now }),
      );
    const back = await own(ahead[2]!, REASON.moreDetail);
    const asked = back && (await approverOf(ctx, back.id));
    if (asked)
      await ctx.asUser(asked.userId, (s) =>
        sendBackRequest(s, asked.requestId, { comment: 'Which panel, and who sits?' }, { now }),
      );
    const taken = await own(ahead[3]!, REASON.takenBack);
    const request = taken && (await ctx.requestOf(DUTY_REQUEST_ENTITY, taken.id));
    if (request) await ctx.as('interviewer', (s) => withdrawRequest(s, request.id, {}, { now }));
    await theirs(ahead[4]!, REASON.proposed);
    const refused = await theirs(ahead[5]!, REASON.declined);
    if (refused)
      await ctx.as('interviewer', (s) =>
        answerDutyProposal(s, { id: refused.id, accept: false }, { now }),
      );
    if (past >= days.from) {
      // Asked after the work: it waits for the manager, then HR. It is then the one left waiting,
      // and the one asked beforehand is agreed, so that no sign-in's inbox grows long.
      await own(past, REASON.late);
      const first = waiting && (await approverOf(ctx, waiting.id));
      if (first)
        await ctx.asUser(first.userId, (s) =>
          approveRequest(s, first.requestId, { comment: null }, { now }),
        );
    }
    tally.add('extra work in each state');
  });
}

/**
 * Before a month closes: the story's own requests still waiting in it are turned down (a sent-back one
 * closed by HR). Returns how many of anyone else's are waiting, which the story leaves to HR.
 */
export async function settleExtraWork(
  ctx: StoryContext,
  tally: Tally,
  days: { from: string; to: string },
  at: Date,
): Promise<number> {
  const waiting = await ctx.db
    .select({
      id: attendanceDutyRequests.id,
      status: attendanceDutyRequests.status,
      reason: attendanceDutyRequests.reason,
    })
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, ctx.orgId),
        inArray(attendanceDutyRequests.status, ['pending', 'sent_back']),
        gte(attendanceDutyRequests.workDate, days.from),
        lte(attendanceDutyRequests.workDate, days.to),
      ),
    );
  for (const row of waiting.filter((r) => STORY_REASONS.has(r.reason))) {
    if (row.status === 'sent_back') {
      await ctx.as(HR, (s) =>
        closeSentBackDuty(s, { id: row.id, reason: 'The month is being closed.' }, { now: at }),
      );
    } else {
      const who = await approverOf(ctx, row.id);
      if (!who) continue;
      await ctx.asUser(who.userId, (s) =>
        rejectRequest(s, who.requestId, { comment: 'The month is being closed.' }, { now: at }),
      );
    }
    tally.add('waiting items decided');
  }
  return waiting.filter((r) => !STORY_REASONS.has(r.reason)).length;
}

/** HR verifies the overtime register of each company's month before it closes. */
export async function verifyRegisters(
  ctx: StoryContext,
  tally: Tally,
  line: Timeline,
  day: string,
  at: Date,
) {
  for (const entity of line.entities) {
    const periods = await ctx.as(HR, (s) =>
      periodsFor(s, { legalEntityId: entity.id, from: day, to: day }),
    );
    const period = periods.find((p) => p.status !== 'closed');
    if (!period) continue;
    const [done] = await ctx.db
      .select({ id: periodCloseRegisterVerifications.id })
      .from(periodCloseRegisterVerifications)
      .where(eq(periodCloseRegisterVerifications.periodId, period.id))
      .limit(1);
    if (done) continue;
    ctx.clock.pin(at);
    await part(tally, `the overtime register of ${entity.code}`, async () => {
      // Verified as shown: the hash of what that person has just read goes back with it.
      const verify = (by: string) =>
        ctx.as(by, async (s) => {
          const { hash } = await overtimeRegister(s, { periodId: period.id }, { now: at });
          await verifyOvertimeRegister(s, { periodId: period.id, hash }, { now: at });
        });
      try {
        // Whoever is in the register or approved something in it leaves it to the other.
        await verify(HR).catch((error: { code?: string }) => {
          const theirs = ['errors.periodClose.registerOwn', 'errors.periodClose.registerApprover'];
          if (!theirs.includes(error.code ?? '')) throw error;
          return verify(HR_CHECKER);
        });
        tally.add('overtime registers verified');
      } catch (error) {
        // A month with no overtime has no register to verify.
        if ((error as { code?: string }).code !== 'errors.periodClose.registerEmpty') throw error;
      }
    });
  }
}
