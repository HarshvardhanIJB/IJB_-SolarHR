import type { ScopedSession } from '@solarhr/core';
import { holidaysOfPerson, type PersonHoliday } from './holidays';
import { listLeaveRequests } from './requests';
import { daysBetween, isDate, type Portion } from './pure';
import { ownPerson } from './person';

/*
 * The team calendar and "who is out" (LVE-04): approved leave, and requests still waiting, of the
 * people the caller may see (their reporting line, or everyone for HR). Scope is the request
 * resource's own: a manager sees their team, an employee only themselves.
 */

export interface CalendarEntry {
  requestId: string;
  personId: string;
  personName: string;
  typeCode: string;
  typeCategory: string;
  typeName: string;
  status: 'pending' | 'approved';
  fromDate: string;
  toDate: string;
  startPortion: Portion;
  endPortion: Portion;
}

export interface TeamCalendar {
  from: string;
  to: string;
  entries: CalendarEntry[];
  /** Holidays at the caller's own place, for the calendar's background. */
  holidays: PersonHoliday[];
}

export async function teamCalendar(
  s: ScopedSession,
  input: { from: string; to: string },
): Promise<TeamCalendar> {
  if (
    !isDate(input.from) ||
    !isDate(input.to) ||
    input.to < input.from ||
    daysBetween(input.from, input.to) > 120
  ) {
    throw new RangeError('errors.leave.badRange');
  }
  const rows = await listLeaveRequests(s, {
    status: ['approved', 'pending'],
    from: input.from,
    to: input.to,
  });
  const entries = rows.map((r) => ({
    requestId: r.id,
    personId: r.personId,
    personName: r.personName,
    typeCode: r.typeCode,
    typeCategory: r.typeCategory,
    typeName: r.typeName,
    status: r.status as 'pending' | 'approved',
    fromDate: r.fromDate,
    toDate: r.effectiveTo ?? r.toDate,
    startPortion: r.startPortion as Portion,
    endPortion: (r.effectiveTo ? 'full' : r.endPortion) as Portion,
  }));
  let holidays: PersonHoliday[] = [];
  try {
    const { personId } = await ownPerson(s);
    const years = [...new Set([input.from.slice(0, 4), input.to.slice(0, 4)])];
    for (const year of years)
      holidays.push(...(await holidaysOfPerson(s, { personId, year: Number(year) })));
    holidays = holidays.filter((h) => h.date >= input.from && h.date <= input.to);
  } catch {
    // A login with no person (a system or admin user) sees no holiday background.
  }
  return { ...input, entries, holidays };
}

export interface OutToday {
  date: string;
  out: {
    personId: string;
    personName: string;
    typeName: string;
    portion: Portion | 'full';
    status: 'approved';
  }[];
  /** Waiting for a decision that covers the day. */
  waiting: number;
}

/** Who is out on a date: approved leave covering it, with the half of the day for half-day leave. */
export async function whoIsOut(s: ScopedSession, date: string): Promise<OutToday> {
  const calendar = await teamCalendar(s, { from: date, to: date });
  const out: OutToday['out'] = [];
  let waiting = 0;
  for (const e of calendar.entries) {
    if (e.status === 'pending') {
      waiting += 1;
      continue;
    }
    const portion: Portion =
      e.fromDate === e.toDate
        ? e.startPortion
        : date === e.fromDate
          ? e.startPortion
          : date === e.toDate
            ? e.endPortion
            : 'full';
    out.push({
      personId: e.personId,
      personName: e.personName,
      typeName: e.typeName,
      portion,
      status: 'approved',
    });
  }
  return { date, out, waiting };
}
