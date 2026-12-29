import { and, asc, eq, gt, gte, inArray, isNull, lte, type SQL } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendanceDutyRequests,
  attendanceRestDays,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  NotFoundError,
  overtimeRulesOn,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { overtimeClassesOn, personCondition } from '@solarhr/module-people';
import { z } from 'zod';
import { now as clockNow } from './clock';
import { loadDirectory, recomputeDays, trustedSession } from './compute';
import { AUDIT } from './constants';
import { countingDutyRequests } from './duty';
import { addDays, isWeeklyOff } from './engine';
import { attendancePermissions as p } from './permissions';
import { policyBook } from './policy';
import { cycleFor, holidaysFor, isPeriodLocked, leaveFor } from './seams';

/*
 * The compensatory rest day owed for a weekly off worked by someone eligible for statutory overtime.
 * What is owed is worked out from the approved work itself, so it cannot drift from the records; HR
 * records the day given in its place, which then counts as a weekly off. It is never paid instead.
 */

export interface RestDayOwed {
  personId: string;
  name: string;
  workedOn: string;
  /** The last day it may still be given. */
  dueBy: string;
  overdue: boolean;
}
export interface RestDayGiven {
  id: string;
  personId: string;
  name: string;
  workedOn: string;
  takenOn: string;
}

async function figuresOn(t: ScopedSession, date: string) {
  const book = await policyBook(t);
  const scope = { date, scope: { country: 'IN' } };
  const protection = book.resolve('worker_protection', scope);
  const overtime = book.resolve('statutory_overtime', scope);
  const number = (from: typeof overtime, field: string) => {
    const value = from.count(field);
    return Number(value.n) / Number(value.d);
  };
  return {
    followingMonths: number(protection, 'rest_day_following_months'),
    perWeek: number(overtime, 'compensatory_holidays_per_week'),
    firstWeekday: number(overtime, 'week_first_weekday'),
  };
}

/** The last day of the month so many months after a date's month. */
function endOfMonthAfter(date: string, months: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + months + 1, 0))
    .toISOString()
    .slice(0, 10);
}

/**
 * Rest days still owed to the people a condition picks, oldest first. However long ago the weekly off
 * was worked: one not given stays owed.
 */
async function owedWhere(
  t: ScopedSession,
  condition: SQL | undefined,
  today: string,
): Promise<RestDayOwed[]> {
  const orgId = t.actor.orgId;
  const worked = await t.tx
    .select({
      requestId: attendanceDutyRequests.id,
      personId: attendanceDutyRequests.personId,
      name: people.fullName,
      date: attendanceDutyRequests.workDate,
      dayType: attendanceDailyRecords.dayType,
    })
    .from(attendanceDutyRequests)
    .innerJoin(people, eq(people.id, attendanceDutyRequests.personId))
    .innerJoin(
      attendanceDailyRecords,
      and(
        eq(attendanceDailyRecords.personId, attendanceDutyRequests.personId),
        eq(attendanceDailyRecords.workDate, attendanceDutyRequests.workDate),
      ),
    )
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        eq(attendanceDutyRequests.status, 'approved'),
        eq(attendanceDutyRequests.kind, 'off_day'),
        inArray(attendanceDailyRecords.dayType, ['weekly_off', 'holiday']),
        gt(attendanceDailyRecords.workedMinutes, 0),
        lte(attendanceDutyRequests.workDate, today),
        condition,
      ),
    )
    .orderBy(asc(attendanceDutyRequests.workDate), asc(people.fullName));
  if (worked.length === 0) return [];
  const ids = [...new Set(worked.map((w) => w.personId))];
  const given = new Set(
    (
      await t.tx
        .select({ personId: attendanceRestDays.personId, workedOn: attendanceRestDays.workedOn })
        .from(attendanceRestDays)
        .where(
          and(
            eq(attendanceRestDays.orgId, orgId),
            inArray(attendanceRestDays.personId, ids),
            isNull(attendanceRestDays.cancelledAt),
          ),
        )
    ).map((r) => `${r.personId}|${r.workedOn}`),
  );
  const counting = await countingDutyRequests(t, ids, worked[0]!.date, today);
  const eligibleOn = new Map<string, Set<string>>();
  const holidayEarnsOn = new Map<string, boolean>();
  const owed: RestDayOwed[] = [];
  // The window is read once someone eligible turns out to be owed: nobody else needs the rule.
  let followingMonths: number | null = null;
  for (const day of worked) {
    if (given.has(`${day.personId}|${day.date}`)) continue;
    if (counting.get(`${day.personId}|${day.date}|off_day`)?.id !== day.requestId) continue;
    if (!eligibleOn.has(day.date)) {
      const classes = await overtimeClassesOn(t.tx, orgId, ids, day.date);
      eligibleOn.set(
        day.date,
        new Set(ids.filter((id) => classes.get(id)?.overtimeClass === 'eligible')),
      );
    }
    if (!eligibleOn.get(day.date)!.has(day.personId)) continue;
    if (day.dayType === 'holiday') {
      const key = `${day.personId}|${day.date}`;
      if (!holidayEarnsOn.has(key)) {
        // By the choices of the pay period the holiday falls in.
        const cycle = await cycleFor(t, { personId: day.personId, date: day.date });
        const choices = await overtimeRulesOn(t.tx, orgId, cycle?.from ?? day.date);
        holidayEarnsOn.set(key, choices.holidayRestDay);
      }
      if (!holidayEarnsOn.get(key)) continue;
    }
    followingMonths ??= (await figuresOn(t, today)).followingMonths;
    const dueBy = endOfMonthAfter(day.date, followingMonths);
    owed.push({
      personId: day.personId,
      name: day.name,
      workedOn: day.date,
      dueBy,
      overdue: today > dueBy,
    });
  }
  return owed;
}

const todayOf = (at: Date) => businessDate('Asia/Kolkata', at);

/** What is owed to named people, for a settlement or a clearance. The caller has checked the right. */
export async function restDaysOwedTo(
  t: ScopedSession,
  personIds: readonly string[],
  options: { now?: Date } = {},
): Promise<RestDayOwed[]> {
  if (personIds.length === 0) return [];
  const today = todayOf(options.now ?? clockNow());
  return owedWhere(t, inArray(attendanceDutyRequests.personId, [...personIds]), today);
}

/**
 * Rest days owed and recently given to the people the reader may see (their own, their team or
 * wider). Needs `attendance.holiday_work.read`.
 */
export async function restDays(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ owed: RestDayOwed[]; given: RestDayGiven[] }> {
  const inScope = await personCondition(s, p['attendance.holiday_work.read']);
  const today = todayOf(options.now ?? clockNow());
  const given = await s.tx
    .select({
      id: attendanceRestDays.id,
      personId: attendanceRestDays.personId,
      name: people.fullName,
      workedOn: attendanceRestDays.workedOn,
      takenOn: attendanceRestDays.takenOn,
    })
    .from(attendanceRestDays)
    .innerJoin(people, eq(people.id, attendanceRestDays.personId))
    .where(
      and(
        eq(attendanceRestDays.orgId, s.actor.orgId),
        isNull(attendanceRestDays.cancelledAt),
        gte(attendanceRestDays.takenOn, addDays(today, -90)),
        inScope,
      ),
    )
    .orderBy(asc(attendanceRestDays.takenOn), asc(people.fullName));
  return { owed: await owedWhere(trustedSession(s), inScope, today), given };
}

export const restDaySchema = z.object({
  personId: z.uuid(),
  workedOn: z.iso.date(),
  takenOn: z.iso.date(),
});
export type RestDayInput = z.input<typeof restDaySchema>;

/** The person, if the caller may record rest days for them; never oneself. */
async function recordable(s: ScopedSession, personId: string): Promise<void> {
  const inScope = await personCondition(s, p['attendance.rest_day.record']);
  const [person] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId), inScope));
  if (!person) throw new NotFoundError();
  if (!s.actor.userId || person.userId === s.actor.userId) throw new AccessDeniedError();
}

/** Records the rest day given for a weekly off worked. Needs `attendance.rest_day.record`. */
export async function giveRestDay(
  s: ScopedSession,
  raw: RestDayInput,
  options: { now?: Date } = {},
): Promise<{ id: string }> {
  const parsed = restDaySchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.attendance.badRestDay');
  const input = parsed.data;
  await recordable(s, input.personId);
  const at = options.now ?? clockNow();
  const orgId = s.actor.orgId;
  const system = trustedSession(s);
  const owed = await restDaysOwedTo(system, [input.personId], { now: at });
  if (!owed.some((o) => o.workedOn === input.workedOn))
    throw new ConflictError('errors.attendance.restDayNotOwed');
  if (input.takenOn <= input.workedOn) throw new ValidationError('errors.attendance.badRestDay');
  if (await isPeriodLocked(system, { personId: input.personId, date: input.takenOn }))
    throw new ConflictError('errors.attendance.periodClosed');
  // The day given must be one the person would otherwise have worked.
  const directory = await loadDirectory(system, [input.personId], input.takenOn, input.takenOn);
  const seat = directory.seatOf(input.personId, input.takenOn);
  if (!seat) throw new ConflictError('errors.attendance.noSeat');
  const roster = directory.rosterOf(input.personId, seat, input.takenOn);
  const [record] = await s.tx
    .select()
    .from(attendanceDailyRecords)
    .where(
      and(
        eq(attendanceDailyRecords.orgId, orgId),
        eq(attendanceDailyRecords.personId, input.personId),
        eq(attendanceDailyRecords.workDate, input.takenOn),
      ),
    );
  // A holiday or approved leave is off already, whether or not the day has been worked out yet.
  const span = { from: input.takenOn, to: input.takenOn };
  const holidays = await holidaysFor(system, {
    ...span,
    legalEntityId: seat.legalEntityId,
    locationId: seat.locationId,
    stateCode: seat.stateCode,
  });
  const leave = await leaveFor(system, { ...span, personIds: [input.personId] });
  const off =
    holidays.some((h) => h.date === input.takenOn) ||
    leave.some((l) => l.date === input.takenOn) ||
    (roster.offDays ? isWeeklyOff(input.takenOn, roster.offDays) : false) ||
    (record !== undefined &&
      (record.dayType !== 'working' || record.status === 'on_leave' || record.workedMinutes > 0));
  if (off) throw new ConflictError('errors.attendance.restDayNotWorkingDay');
  const figures = await figuresOn(system, input.takenOn);
  const back = (new Date(`${input.takenOn}T00:00:00Z`).getUTCDay() - figures.firstWeekday + 7) % 7;
  const weekFrom = addDays(input.takenOn, -back);
  const sameWeek = await s.tx
    .select({ id: attendanceRestDays.id })
    .from(attendanceRestDays)
    .where(
      and(
        eq(attendanceRestDays.orgId, orgId),
        eq(attendanceRestDays.personId, input.personId),
        isNull(attendanceRestDays.cancelledAt),
        gte(attendanceRestDays.takenOn, weekFrom),
        lte(attendanceRestDays.takenOn, addDays(weekFrom, 6)),
      ),
    );
  if (sameWeek.length >= figures.perWeek)
    throw new ConflictError('errors.attendance.restDayWeekFull');
  const [row] = await system.tx
    .insert(attendanceRestDays)
    .values({
      orgId,
      personId: input.personId,
      legalEntityId: seat.legalEntityId,
      departmentId: seat.departmentId,
      workedOn: input.workedOn,
      takenOn: input.takenOn,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoNothing()
    .returning({ id: attendanceRestDays.id });
  if (!row) throw new ConflictError('errors.attendance.restDayTaken');
  const worked = await recomputeDays(system, {
    personIds: [input.personId],
    from: input.takenOn,
    to: input.takenOn,
    now: at,
  });
  // A day already here that cannot be worked out would stay absent: said, and nothing recorded.
  if (input.takenOn <= todayOf(at) && worked.skipped > 0)
    throw new ConflictError('errors.attendance.restDayNotWorkedOut');
  await s.audit({
    action: 'attendance.rest_day.give',
    entityType: AUDIT.restDay,
    entityId: row.id,
    after: { workedOn: input.workedOn, takenOn: input.takenOn },
    metadata: { personId: input.personId },
  });
  return { id: row.id };
}

/** Takes back a rest day recorded by mistake; it is owed again. Needs `attendance.rest_day.record`. */
export async function cancelRestDay(
  s: ScopedSession,
  input: { id: string },
  options: { now?: Date } = {},
): Promise<void> {
  const orgId = s.actor.orgId;
  const [row] = await s.tx
    .select()
    .from(attendanceRestDays)
    .where(and(eq(attendanceRestDays.orgId, orgId), eq(attendanceRestDays.id, input.id)));
  // The right is asked before anything is said about the row.
  await recordable(s, row?.personId ?? input.id);
  if (!row || row.cancelledAt) throw new NotFoundError();
  const at = options.now ?? clockNow();
  const system = trustedSession(s);
  if (await isPeriodLocked(system, { personId: row.personId, date: row.takenOn }))
    throw new ConflictError('errors.attendance.periodClosed');
  await system.tx
    .update(attendanceRestDays)
    .set({ cancelledAt: at, cancelledBy: s.actor.userId, updatedBy: s.actor.userId })
    .where(eq(attendanceRestDays.id, row.id));
  const worked = await recomputeDays(system, {
    personIds: [row.personId],
    from: row.takenOn,
    to: row.takenOn,
    now: at,
  });
  if (row.takenOn <= todayOf(at) && worked.skipped > 0)
    throw new ConflictError('errors.attendance.restDayNotWorkedOut');
  await s.audit({
    action: 'attendance.rest_day.cancel',
    entityType: AUDIT.restDay,
    entityId: row.id,
    before: { workedOn: row.workedOn, takenOn: row.takenOn },
    metadata: { personId: row.personId },
  });
}
