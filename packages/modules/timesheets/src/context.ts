import { and, eq, gte, isNull, lte, or, sql } from '@solarhr/db/orm';
import { positionVersions, timesheetFillers, timesheetSettings } from '@solarhr/db';
import { businessDate, type ScopedSession } from '@solarhr/core';
import {
  holidaysFor,
  isWeeklyOff,
  leaveFor,
  loadDirectory,
  orgTimeZone,
  type HolidayEntry,
} from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { DEFAULT_SETTINGS } from './constants';
import { shiftMinutes, type DayFacts, type DateRange, datesIn } from './pure';

export type Settings = {
  weekStartDay: number;
  maxDayMinutes: number;
  toleranceMinutes: number;
  remindAfterDays: number;
  remindApproverAfterDays: number;
};

/**
 * A week is stored on the grid the start day draws. A save of a week shares this lock; changing the
 * start day takes it alone, so no first week lands on the old grid while the grid is changing.
 */
export async function lockGrid(s: ScopedSession, mode: 'share' | 'change'): Promise<void> {
  const key = `timesheets:grid:${s.actor.orgId}`;
  await s.tx.execute(
    mode === 'share'
      ? sql`select pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`
      : sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
  );
}

export async function orgSettings(s: ScopedSession): Promise<Settings> {
  const [row] = await s.tx
    .select()
    .from(timesheetSettings)
    .where(eq(timesheetSettings.orgId, s.actor.orgId));
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    weekStartDay: row.weekStartDay,
    maxDayMinutes: row.maxDayMinutes,
    toleranceMinutes: row.toleranceMinutes,
    remindAfterDays: row.remindAfterDays,
    remindApproverAfterDays: row.remindApproverAfterDays,
  };
}

export async function today(s: ScopedSession, at: Date = clockNow()): Promise<string> {
  return businessDate(await orgTimeZone(s), at);
}

export interface Filler {
  kind: 'department' | 'grade' | 'position';
  targetId: string;
}

export async function fillerRules(s: ScopedSession): Promise<Filler[]> {
  const rows = await s.tx
    .select({ kind: timesheetFillers.kind, targetId: timesheetFillers.targetId })
    .from(timesheetFillers)
    .where(eq(timesheetFillers.orgId, s.actor.orgId));
  return rows as Filler[];
}

type Directory = Awaited<ReturnType<typeof loadDirectory>>;
type Seat = NonNullable<ReturnType<Directory['seatOf']>>;

export const asksFor = (
  seat: Pick<Seat, 'departmentId' | 'gradeId' | 'positionId'>,
  rules: readonly Filler[],
): boolean =>
  rules.some(
    (r) =>
      (r.kind === 'department' && r.targetId === seat.departmentId) ||
      (r.kind === 'grade' && r.targetId === seat.gradeId) ||
      (r.kind === 'position' && r.targetId === seat.positionId),
  );

export interface PersonDay extends DayFacts {
  /** The setting asks this person for a timesheet on this day. */
  asked: boolean;
  seat: Seat | null;
}

/**
 * The days of several people, from the roster, the holiday calendars and approved leave. One
 * directory read and one leave read, holidays once per place.
 */
export async function loadDays(
  s: ScopedSession,
  personIds: readonly string[],
  range: DateRange,
): Promise<Map<string, PersonDay[]>> {
  const dates = datesIn(range);
  const out = new Map<string, PersonDay[]>();
  if (personIds.length === 0 || dates.length === 0) return out;
  const directory = await loadDirectory(s, personIds, range.from, range.to);
  const rules = await fillerRules(s);
  const timeZone = await orgTimeZone(s);
  const leave = new Map(
    (await leaveFor(s, { personIds, from: range.from, to: range.to })).map((l) => [
      `${l.personId}|${l.date}`,
      l,
    ]),
  );
  const holidayCache = new Map<string, readonly HolidayEntry[]>();
  const holidaysOf = async (seat: Seat) => {
    const key = `${seat.legalEntityId}|${seat.locationId}|${seat.stateCode}`;
    let found = holidayCache.get(key);
    if (!found) {
      found = await holidaysFor(s, {
        from: range.from,
        to: range.to,
        legalEntityId: seat.legalEntityId,
        locationId: seat.locationId,
        stateCode: seat.stateCode,
      });
      holidayCache.set(key, found);
    }
    return found;
  };
  for (const personId of personIds) {
    const days: PersonDay[] = [];
    for (const date of dates) {
      const seat = directory.seatOf(personId, date);
      if (!seat) {
        days.push({
          date,
          employed: false,
          shiftMinutes: 0,
          weeklyOff: false,
          holiday: null,
          leave: null,
          asked: false,
          seat: null,
        });
        continue;
      }
      const roster = directory.rosterOf(personId, seat, date);
      const holiday = (await holidaysOf(seat)).find((h) => h.date === date)?.label ?? null;
      const away = leave.get(`${personId}|${date}`);
      days.push({
        date,
        employed: true,
        shiftMinutes: roster.shift ? shiftMinutes(date, roster.shift, timeZone) : 0,
        weeklyOff: roster.offDays ? isWeeklyOff(date, roster.offDays) : false,
        holiday,
        leave: away ? { portion: away.portion, label: away.label } : null,
        asked: asksFor(seat, rules),
        seat,
      });
    }
    out.set(personId, days);
  }
  return out;
}

/** The seat and every seat above it on a date (for "this team and everyone below"). */
export async function seatLine(
  s: ScopedSession,
  positionId: string,
  date: string,
): Promise<string[]> {
  const rows = await s.tx
    .select({
      positionId: positionVersions.positionId,
      reportsTo: positionVersions.reportsToPositionId,
    })
    .from(positionVersions)
    .where(
      and(
        eq(positionVersions.orgId, s.actor.orgId),
        lte(positionVersions.effectiveFrom, date),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, date)),
      ),
    );
  const up = new Map(rows.map((r) => [r.positionId, r.reportsTo]));
  const line: string[] = [];
  let cursor: string | null = positionId;
  while (cursor && !line.includes(cursor)) {
    line.push(cursor);
    cursor = up.get(cursor) ?? null;
  }
  return line;
}
