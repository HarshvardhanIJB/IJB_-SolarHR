import { and, asc, eq, gte, inArray, lt, lte, sql } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendanceHolidayClaims,
  attendancePunches,
  attendanceRegularisations,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  businessDate,
  grantsFor,
  type ScopedSession,
} from '@solarhr/core';
import { loadSummaries, personCondition, type PersonSummary } from '@solarhr/module-people';
import { now as clockNow } from './clock';
import { orgTimeZone, recomputeDays, validateRange, type RecomputeSummary } from './compute';
import { MAX_RANGE_DAYS } from './constants';
import { eachDate } from './engine';
import { dayCodesFor, type DayCodes } from './codes';
import { attendancePermissions as p } from './permissions';
import { checkInsOn } from './punch';
import { can, dayContext, ownPerson } from './person';
import { correctionWindow, type CorrectionWindow } from './regularisation';
import { recordsResource } from './resources';

export type DailyRecord = typeof attendanceDailyRecords.$inferSelect;

/**
 * Stored daily records of the given people between two dates, within the caller's scope. This is
 * the read function for the later packages (period close, payroll): it never computes, it returns
 * what is stored. Needs `attendance.record.read`; people out of scope are simply absent.
 */
export async function dailyRecords(
  s: ScopedSession,
  query: { personIds: readonly string[]; from: string; to: string },
): Promise<DailyRecord[]> {
  validateRange(query.from, query.to);
  if (eachDate(query.from, query.to).length > 366)
    throw new RangeError('errors.attendance.rangeTooLong');
  if (query.personIds.length === 0) return [];
  return s.list(recordsResource, {
    where: and(
      inArray(attendanceDailyRecords.personId, [...query.personIds]),
      gte(attendanceDailyRecords.workDate, query.from),
      lte(attendanceDailyRecords.workDate, query.to),
    ),
    orderBy: [asc(attendanceDailyRecords.personId), asc(attendanceDailyRecords.workDate)],
    limit: 100_000,
  });
}

/** People the caller may read attendance for (their own, their team's, or wider). */
async function visiblePeopleIds(s: ScopedSession, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const condition = await personCondition(s, p['attendance.record.read']);
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, inArray(people.id, [...ids])));
  return rows.map((r) => r.id);
}

/**
 * Recomputes days for people the caller can see. Needs `attendance.record.recompute`. For
 * "an input changed" (a rule version, a holiday list, leave) when the owning package did not do it.
 */
export async function recomputeForPeople(
  s: ScopedSession,
  input: { personIds: readonly string[]; from: string; to: string },
  options: { now?: Date } = {},
): Promise<RecomputeSummary> {
  if (!can(s, p['attendance.record.recompute'])) throw new AccessDeniedError();
  const personIds = await visiblePeopleIds(s, input.personIds);
  return recomputeDays(s, {
    personIds,
    from: input.from,
    to: input.to,
    ...(options.now ? { now: options.now } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// My attendance

export interface MonthSummary {
  personId: string;
  month: string;
  from: string;
  to: string;
  today: string;
  counts: Record<string, number>;
  lateDays: number;
  workedMinutes: number;
  pendingRegularisations: number;
  pendingClaims: number;
}

function monthBounds(month: string): { from: string; to: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw new ValidationError('errors.attendance.badDate');
  const from = `${month}-01`;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from, to: `${month}-${String(last).padStart(2, '0')}` };
}

export interface ShownCode {
  code: string;
  name: string;
}

export interface MonthCodes {
  legend: ShownCode[];
  byDate: Record<string, ShownCode>;
}

const shown = (codes: DayCodes, r: DailyRecord): ShownCode | null => {
  const found = codes.of(r.personId, r.workDate, r);
  return found ? { code: found.code, name: found.name } : null;
};

/** The signed-in person's month: records for every day up to today, with a summary. */
export async function myMonth(
  s: ScopedSession,
  input: { month: string },
  options: { now?: Date } = {},
): Promise<{ summary: MonthSummary; records: DailyRecord[]; codes: MonthCodes | null }> {
  if (!can(s, p['attendance.record.read'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  const { from, to } = monthBounds(input.month);
  const today = businessDate(await orgTimeZone(s), at);
  await recomputeDays(s, { personIds: [personId], from, to, now: at, only: 'missing' });
  const records = await dailyRecords(s, { personIds: [personId], from, to });
  const counts: Record<string, number> = {};
  for (const r of records) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const company = await dayCodesFor(s, { personIds: [personId], from, to });
  let codes: MonthCodes | null = null;
  if (company) {
    codes = { legend: company.legend, byDate: {} };
    for (const r of records) {
      const code = shown(company, r);
      if (code) codes.byDate[r.workDate] = code;
    }
  }
  const [reg] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(attendanceRegularisations)
    .where(
      and(
        eq(attendanceRegularisations.orgId, s.actor.orgId),
        eq(attendanceRegularisations.personId, personId),
        eq(attendanceRegularisations.status, 'pending'),
      ),
    );
  const [claims] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(attendanceHolidayClaims)
    .where(
      and(
        eq(attendanceHolidayClaims.orgId, s.actor.orgId),
        eq(attendanceHolidayClaims.personId, personId),
        eq(attendanceHolidayClaims.status, 'pending'),
      ),
    );
  return {
    summary: {
      personId,
      month: input.month,
      from,
      to,
      today,
      counts,
      lateDays: records.filter((r) => r.flags.includes('late')).length,
      workedMinutes: records.reduce((sum, r) => sum + r.workedMinutes, 0),
      pendingRegularisations: reg?.n ?? 0,
      pendingClaims: claims?.n ?? 0,
    },
    records,
    codes,
  };
}

// ---------------------------------------------------------------------------------------------
// One day

export interface DayDetail {
  person: { id: string; name: string };
  record: DailyRecord | null;
  /** The company's code for the day, when it has saved codes. */
  code: ShownCode | null;
  /** Until when a correction may be asked; only on the viewer's own day. */
  correction: CorrectionWindow | null;
  punches: {
    id: string;
    direction: 'in' | 'out';
    at: string;
    clientAt: string | null;
    kind: string;
    source: string;
    locationStatus: string;
    hasSelfie: boolean;
  }[];
  regularisations: { id: string; kind: string; status: string; reason: string }[];
  claim: { id: string; status: string; outcome: string; dayKind: string } | null;
  canViewSelfie: boolean;
  /** The viewer may open where this day's punches and check-ins were made. */
  canViewLocations: boolean;
  /**
   * The person's own check-ins; empty for anyone else, who sees them (with where they were made)
   * through the audited view of the day's locations.
   */
  checkIns: {
    id: string;
    at: string;
    place: string | null;
    note: string | null;
    hasPhoto: boolean;
  }[];
}

/** The record of one person and day with the punches that made it and the corrections around it. */
export async function dayDetail(
  s: ScopedSession,
  input: { personId: string; date: string },
  options: { now?: Date } = {},
): Promise<DayDetail> {
  const [visible] = await visiblePeopleIds(s, [input.personId]);
  if (!visible) throw new NotFoundError();
  const at = options.now ?? clockNow();
  await recomputeDays(s, {
    personIds: [input.personId],
    from: input.date,
    to: input.date,
    now: at,
    only: 'missing',
  });
  const [person] = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  const [record] = await s.tx
    .select()
    .from(attendanceDailyRecords)
    .where(
      and(
        eq(attendanceDailyRecords.orgId, s.actor.orgId),
        eq(attendanceDailyRecords.personId, input.personId),
        eq(attendanceDailyRecords.workDate, input.date),
      ),
    );
  const day = await dayContext(s, input.personId, input.date);
  const punches = await s.tx
    .select()
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.personId, input.personId),
        gte(attendancePunches.punchedAt, new Date(day.window.from)),
        lt(attendancePunches.punchedAt, new Date(day.window.to)),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt), asc(attendancePunches.id));
  const regularisations = await s.tx
    .select()
    .from(attendanceRegularisations)
    .where(
      and(
        eq(attendanceRegularisations.orgId, s.actor.orgId),
        eq(attendanceRegularisations.personId, input.personId),
        eq(attendanceRegularisations.workDate, input.date),
      ),
    )
    .orderBy(asc(attendanceRegularisations.createdAt));
  const [claim] = await s.tx
    .select()
    .from(attendanceHolidayClaims)
    .where(
      and(
        eq(attendanceHolidayClaims.orgId, s.actor.orgId),
        eq(attendanceHolidayClaims.personId, input.personId),
        eq(attendanceHolidayClaims.workDate, input.date),
      ),
    );
  let canViewSelfie = false;
  if (can(s, p['attendance.selfie.view'])) {
    const selfieScope = await personCondition(s, p['attendance.selfie.view']);
    const rows = await s.tx
      .select({ id: people.id })
      .from(people)
      .where(and(selfieScope, eq(people.id, input.personId)));
    canViewSelfie = rows.length > 0;
  }
  const company = record
    ? await dayCodesFor(s, { personIds: [input.personId], from: input.date, to: input.date })
    : null;
  const [subject] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  const mine = s.actor.userId !== null && subject?.userId === s.actor.userId;
  let canViewLocations = mine;
  if (!mine && can(s, p['attendance.location.view'])) {
    const rows = await s.tx
      .select({ id: people.id })
      .from(people)
      .where(
        and(await personCondition(s, p['attendance.location.view']), eq(people.id, input.personId)),
      );
    canViewLocations = rows.length > 0;
  }
  return {
    person: { id: person!.id, name: person!.name },
    record: record ?? null,
    code: company && record ? shown(company, record) : null,
    correction: mine ? await correctionWindow(s, input, { now: at }) : null,
    punches: punches.map((row) => ({
      id: row.id,
      direction: row.direction as 'in' | 'out',
      at: row.punchedAt.toISOString(),
      clientAt: row.clientTime ? row.clientTime.toISOString() : null,
      kind: row.kind,
      source: row.source,
      locationStatus: row.locationStatus,
      hasSelfie: row.selfieDocumentId !== null,
    })),
    regularisations: regularisations.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      reason: r.reason,
    })),
    claim: claim
      ? { id: claim.id, status: claim.status, outcome: claim.outcome, dayKind: claim.dayKind }
      : null,
    canViewSelfie,
    canViewLocations,
    checkIns: mine ? await checkInsOn(s, input.personId, input.date) : [],
  };
}

// ---------------------------------------------------------------------------------------------
// Team view

export interface TeamCell {
  status: string;
  flags: string[];
  workedMinutes: number;
  lateMinutes: number;
  /** The company's code for the day, when it has saved codes. */
  code?: string;
  codeName?: string;
}

export interface TeamGrid {
  /** What the company's codes mean; null while it has saved none. */
  legend: ShownCode[] | null;
  from: string;
  to: string;
  today: string;
  days: string[];
  people: {
    personId: string;
    fullName: string;
    employeeCode: string | null;
    title: string | null;
    department: string | null;
    departmentId: string | null;
    grade: string | null;
    cells: Record<string, TeamCell>;
  }[];
  /** Counts for today across the people shown. */
  now: {
    present: number;
    notIn: number;
    onLeave: number;
    off: number;
    other: number;
    total: number;
  };
}

export interface TeamFilter {
  from: string;
  to: string;
  departmentId?: string | undefined;
  search?: string | undefined;
  /** Only people with a late, absent or missing check-out day in the range. */
  onlyIssues?: boolean | undefined;
}

const IN_STATUSES = new Set(['present', 'work_from_home', 'on_duty', 'half_day']);

/** People in the caller's team (or wider scope) by days, with who is in today. Excludes the caller. */
export async function teamGrid(
  s: ScopedSession,
  filter: TeamFilter,
  options: { now?: Date } = {},
): Promise<TeamGrid> {
  const grants = grantsFor(s.actor, p['attendance.record.read']);
  if (grants.length === 0 || grants.every((g) => g.scopeType === 'self'))
    throw new AccessDeniedError();
  validateRange(filter.from, filter.to);
  const days = eachDate(filter.from, filter.to);
  if (days.length > MAX_RANGE_DAYS) throw new RangeError('errors.attendance.rangeTooLong');
  const at = options.now ?? clockNow();
  const today = businessDate(await orgTimeZone(s), at);

  const condition = await personCondition(s, p['attendance.record.read']);
  const summaries = (await loadSummaries(s, condition))
    .filter((x) => x.status === 'active' && x.userId !== s.actor.userId)
    .filter((x) => !filter.departmentId || x.departmentId === filter.departmentId)
    .filter(
      (x) =>
        !filter.search || x.fullName.toLowerCase().includes(filter.search.trim().toLowerCase()),
    );
  const ids = summaries.map((x) => x.personId);
  const upTo = filter.to > today ? today : filter.to;
  if (ids.length > 0 && upTo >= filter.from) {
    await recomputeDays(s, {
      personIds: ids,
      from: filter.from,
      to: upTo,
      now: at,
      only: 'missing',
    });
  }
  const records = await dailyRecords(s, { personIds: ids, from: filter.from, to: filter.to });
  const company = await dayCodesFor(s, { personIds: ids, from: filter.from, to: filter.to });
  const byPerson = new Map<string, Record<string, TeamCell>>();
  for (const r of records) {
    const cells = byPerson.get(r.personId) ?? {};
    const code = company ? shown(company, r) : null;
    cells[r.workDate] = {
      status: r.status,
      flags: r.flags,
      workedMinutes: r.workedMinutes,
      lateMinutes: r.lateMinutes,
      ...(code ? { code: code.code, codeName: code.name } : {}),
    };
    byPerson.set(r.personId, cells);
  }
  const issue = (cells: Record<string, TeamCell>) =>
    Object.values(cells).some(
      (c) => c.status === 'absent' || c.flags.includes('late') || c.flags.includes('missing_out'),
    );
  const rows: TeamGrid['people'] = summaries
    .map((x: PersonSummary) => ({
      personId: x.personId,
      fullName: x.fullName,
      employeeCode: x.employeeCode,
      title: x.title,
      department: x.department,
      departmentId: x.departmentId,
      grade: x.grade,
      cells: byPerson.get(x.personId) ?? {},
    }))
    .filter((x) => !filter.onlyIssues || issue(x.cells));
  const tally = { present: 0, notIn: 0, onLeave: 0, off: 0, other: 0, total: rows.length };
  for (const row of rows) {
    const cell = row.cells[today];
    if (!cell) tally.other += 1;
    else if (cell.flags.includes('not_in_yet')) tally.notIn += 1;
    else if (IN_STATUSES.has(cell.status)) tally.present += 1;
    else if (cell.status === 'on_leave') tally.onLeave += 1;
    else if (cell.status === 'weekly_off' || cell.status === 'holiday') tally.off += 1;
    else tally.other += 1;
  }
  return {
    from: filter.from,
    to: filter.to,
    today,
    days,
    people: rows,
    now: tally,
    legend: company?.legend ?? null,
  };
}
