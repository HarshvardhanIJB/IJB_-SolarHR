import { and, desc, eq, gt, gte, inArray, lte, ne, or } from '@solarhr/db/orm';
import { attendanceDailyRecords, attendanceDutyRequests, employments, people } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import {
  countingDutyRequests,
  dailyRecords,
  policyBook as attendanceBook,
  readGradePolicy,
  recordsResource,
} from '@solarhr/module-attendance';
import { overtimeClassesOn } from '@solarhr/module-people';
import { can, trustedSession } from './context';
import { periodClosePermissions as p } from './permissions';
import { policyBook, readOvertimePolicy, readStatutoryRules, type StatutoryRules } from './policy';
import { weekOf } from './pure/statutory';

/*
 * Extra work nobody approved beforehand: recorded, shown, and earning nothing. Only for people with an
 * overtime class (the unclassed are treated as before): a weekly off or holiday worked, by anyone
 * classed, and for the eligible also a working day run over by the overtime policy's minimum. An
 * exempt person's longer working day earns nothing with or without approval, so it is not listed.
 *
 * Unapproved hours earn nothing, and are never out of sight: for the eligible, each line says what
 * the week came to and whether it passed the statutory hours, and a week that passed them with
 * nothing else to show for it gets a line of its own.
 */

export interface UnapprovedWork {
  personId: string;
  name: string;
  date: string;
  /** `week`: a week past the statutory hours that no single day's line accounts for. */
  kind: 'overtime' | 'off_day' | 'week';
  minutes: number;
  /** For the eligible: what the week came to, and whether that passed the statutory hours. */
  week?: { workedMinutes: number; pastStatutory: boolean };
  /** The day was approved for fewer minutes than were worked over: these are the rest. */
  beyondApproved: boolean;
  /** Why an approval that exists gives nothing: given after the work began, or by one person. */
  why: 'began_first' | 'one_approver' | null;
}

export interface UnapprovedWorkList {
  /** Newest first. */
  items: UnapprovedWork[];
  /** True when older days were left out: the list is not the whole of the dates asked for. */
  truncated: boolean;
}

/** How many candidate days are looked at. */
const LIMIT = 2000;

/** In the reader's attendance scope, between two dates. */
export async function unapprovedWork(
  s: ScopedSession,
  input: { from: string; to: string },
  options: { limit?: number } = {},
): Promise<UnapprovedWorkList> {
  const limit = options.limit ?? LIMIT;
  const none = { items: [], truncated: false };
  const orgId = s.actor.orgId;
  const t = trustedSession(s);
  // Who is classed at all, and who can earn overtime, asked first: the days of everyone else must
  // not use up the list.
  const everyone = (
    await t.tx
      .selectDistinct({ id: employments.personId })
      .from(employments)
      .where(eq(employments.orgId, orgId))
  ).map((e) => e.id);
  const atEnd = await overtimeClassesOn(t.tx, orgId, everyone, input.to);
  if (atEnd.size === 0) return none;
  const atStart = await overtimeClassesOn(t.tx, orgId, everyone, input.from, {
    periodTo: input.to,
  });
  const classed = [...new Set([...atEnd.keys(), ...atStart.keys()])];
  const eligible = classed.filter(
    (id) =>
      atEnd.get(id)?.overtimeClass === 'eligible' || atStart.get(id)?.overtimeClass === 'eligible',
  );
  const offDay = ne(attendanceDailyRecords.dayType, 'working');
  const ranOver = and(
    gt(attendanceDailyRecords.workedMinutes, attendanceDailyRecords.expectedMinutes),
    inArray(attendanceDailyRecords.personId, eligible),
  );
  const found = await s.list(recordsResource, {
    where: and(
      gte(attendanceDailyRecords.workDate, input.from),
      lte(attendanceDailyRecords.workDate, input.to),
      gt(attendanceDailyRecords.workedMinutes, 0),
      inArray(attendanceDailyRecords.personId, classed),
      eligible.length > 0 ? or(offDay, ranOver) : offDay,
    ),
    orderBy: [desc(attendanceDailyRecords.workDate), desc(attendanceDailyRecords.personId)],
    limit: limit + 1,
  });
  const records = found.slice(0, limit);
  const truncated = found.length > limit;
  const overtime = await policyBook(s);
  // The week against the statutory hours is for HR: nobody else is shown it, or warned by it.
  const forHr = can(s, p['period.overtime.verify']);
  const weeks = await eligibleWeeks(t, overtime, input, forHr ? eligible : []);
  if (records.length === 0 && weeks.size === 0) return none;
  const ids = [...new Set(records.map((r) => r.personId))];
  const approvals = await countingDutyRequests(t, ids, input.from, input.to);
  const given = new Map(
    (
      await t.tx
        .select({
          personId: attendanceDutyRequests.personId,
          date: attendanceDutyRequests.workDate,
          kind: attendanceDutyRequests.kind,
          late: attendanceDutyRequests.late,
        })
        .from(attendanceDutyRequests)
        .where(
          and(
            eq(attendanceDutyRequests.orgId, orgId),
            inArray(attendanceDutyRequests.personId, ids),
            eq(attendanceDutyRequests.status, 'approved'),
            gte(attendanceDutyRequests.workDate, input.from),
            lte(attendanceDutyRequests.workDate, input.to),
          ),
        )
    ).map((r) => [
      `${r.personId}|${r.date}|${r.kind}`,
      r.late ? ('one_approver' as const) : ('began_first' as const),
    ]),
  );
  const classesOn = new Map<string, Awaited<ReturnType<typeof overtimeClassesOn>>>();
  const classOn = async (personId: string, date: string) => {
    let day = classesOn.get(date);
    if (!day) {
      day = await overtimeClassesOn(t.tx, orgId, ids, date);
      classesOn.set(date, day);
    }
    return day.get(personId)?.overtimeClass ?? null;
  };
  const attendance = await attendanceBook(t);
  const listed: Omit<UnapprovedWork, 'name'>[] = [];
  for (const r of records) {
    const held = await classOn(r.personId, r.workDate);
    if (!held) continue;
    const off = r.dayType !== 'working';
    if (!off && held !== 'eligible') continue;
    const kind = off ? 'off_day' : 'overtime';
    const approved = approvals.get(`${r.personId}|${r.workDate}|${kind}`);
    // Off-day duty approved is banded by the hours worked; overtime stops at the minutes approved.
    if (approved && off) continue;
    const minutes = off
      ? r.workedMinutes
      : r.workedMinutes - r.expectedMinutes - (approved?.minutes ?? 0);
    const least = off
      ? (readGradePolicy(attendance, r.gradeCode, r.workDate)?.holidayWork.minMinutes ?? 1)
      : (readOvertimePolicy(overtime, r.gradeCode, r.workDate)?.minMinutes ?? 1);
    // Past an approval any minute is unapproved; with none, the policy's minimum applies.
    if (minutes < (approved ? 1 : Math.max(1, least))) continue;
    listed.push({
      personId: r.personId,
      date: r.workDate,
      kind,
      minutes,
      beyondApproved: Boolean(approved),
      why: approved ? null : (given.get(`${r.personId}|${r.workDate}|${kind}`) ?? null),
    });
  }
  const seen = new Set<string>();
  for (const line of listed) {
    const rules = weeks.first;
    if (!rules) break;
    const key = `${line.personId}|${weekOf(line.date, rules.firstWeekday).from}`;
    const week = weeks.get(key);
    if (!week) continue;
    seen.add(key);
    line.week = { workedMinutes: week.workedMinutes, pastStatutory: week.past };
  }
  // A list cut to its newest days leaves older weeks out with them.
  const oldest = truncated ? records.at(-1)?.workDate : undefined;
  for (const [key, week] of weeks) {
    if (seen.has(key) || week.unapprovedMinutes <= 0) continue;
    if (oldest && week.date < oldest) continue;
    listed.push({
      personId: week.personId,
      date: week.date,
      kind: 'week',
      minutes: week.unapprovedMinutes,
      beyondApproved: false,
      why: null,
      week: { workedMinutes: week.workedMinutes, pastStatutory: true },
    });
  }
  if (listed.length === 0) return { items: [], truncated };
  const names = new Map(
    (
      await t.tx
        .select({ id: people.id, name: people.fullName })
        .from(people)
        .where(
          and(
            eq(people.orgId, orgId),
            inArray(people.id, [...new Set(listed.map((f) => f.personId))]),
          ),
        )
    ).map((p) => [p.id, p.name]),
  );
  return {
    items: listed
      .map((f) => ({ ...f, name: names.get(f.personId) ?? '' }))
      .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name)),
    truncated,
  };
}

interface EligibleWeek {
  personId: string;
  /** The week's last day, or the last day asked for. */
  date: string;
  workedMinutes: number;
  past: boolean;
  /** Of the hours past the statutory week, those nobody approved. */
  unapprovedMinutes: number;
}

/** What each week of each eligible person came to, keyed `person|week start`. */
async function eligibleWeeks(
  t: ScopedSession,
  book: Awaited<ReturnType<typeof policyBook>>,
  input: { from: string; to: string },
  eligible: readonly string[],
): Promise<Map<string, EligibleWeek> & { first?: StatutoryRules }> {
  const out: Map<string, EligibleWeek> & { first?: StatutoryRules } = new Map();
  // Nobody eligible: the statutory figures concern no line, and are not read.
  if (eligible.length === 0) return out;
  const rules = readStatutoryRules(book, input.to);
  if (!rules) return out;
  out.first = rules;
  const from = weekOf(input.from, rules.firstWeekday).from;
  const records = await dailyRecords(t, { personIds: eligible, from, to: input.to });
  const approvals = await countingDutyRequests(t, eligible, from, input.to);
  const classes = await overtimeClassesOn(t.tx, t.actor.orgId, eligible, input.to);
  const approved = new Map<string, number>();
  for (const [key, approval] of approvals) {
    const [personId, date] = key.split('|') as [string, string];
    const week = `${personId}|${weekOf(date, rules.firstWeekday).from}`;
    approved.set(week, (approved.get(week) ?? 0) + approval.minutes);
  }
  for (const r of records) {
    if (classes.get(r.personId)?.overtimeClass !== 'eligible') continue;
    const span = weekOf(r.workDate, rules.firstWeekday);
    const key = `${r.personId}|${span.from}`;
    const week = out.get(key) ?? {
      personId: r.personId,
      date: span.to < input.to ? span.to : input.to,
      workedMinutes: 0,
      past: false,
      unapprovedMinutes: 0,
    };
    week.workedMinutes += r.workedMinutes;
    week.past = week.workedMinutes > rules.weeklyMinutes;
    week.unapprovedMinutes = week.workedMinutes - rules.weeklyMinutes - (approved.get(key) ?? 0);
    out.set(key, week);
  }
  return out;
}
