import type { HolidayWorkPolicy } from './policy';
import { overtimeClassesOn } from '@solarhr/module-people';
import { createHash } from 'node:crypto';
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendanceDayMarkers,
  attendanceRestDays,
  attendancePunches,
  attendanceRosterAssignments,
  attendanceShiftVersions,
  attendanceShifts,
  attendanceWeekPatternVersions,
  attendanceWeekPatterns,
  employments,
  grades,
  locations,
  orgs,
  positionVersions,
} from '@solarhr/db';
import { ScopedSession, businessDate, getFieldCipher, systemActor } from '@solarhr/core';
import {
  addDays,
  computeDay,
  dayStartMs,
  dayWindow,
  eachDate,
  isWeeklyOff,
  type DayInput,
  type DayMarkerInput,
  type DayResult,
  type OffDay,
  type PunchInput,
  type ShiftTimes,
} from './engine';
import { AUDIT, MAX_RANGE_DAYS } from './constants';
import { now as clockNow } from './clock';
import { policyBook, readGradePolicy, readStatutoryLimits, type GradePolicy } from './policy';
import { holidaysFor, isPeriodLocked, leaveFor } from './seams';
import { raiseHolidayClaim } from './holiday-work';
import { countingDutyRequests } from './duty';

/*
 * Turning stored inputs into stored daily records. `recomputeDays` loads everything the day
 * engine needs for a set of people and dates in a handful of queries (employment, seat versions,
 * roster, shift and pattern versions, punches, markers, holidays, leave, policy), runs the pure
 * engine for each person and day, and writes the record only when its inputs changed (the inputs
 * hash), so calling it again is a no-op. Days in a closed period are never touched.
 */

export interface RecomputeInput {
  personIds: readonly string[];
  from: string;
  to: string;
  /** The instant of the computation; defaults to the module clock. */
  now?: Date;
  /** `missing`: only days with no record yet, and today. Default `all`. */
  only?: 'all' | 'missing';
}

export interface RecomputeSummary {
  written: number;
  unchanged: number;
  /** Days left alone: closed period, no employment, or no policy in force. */
  skipped: number;
  /** Worked off days whose holiday-work claim could not be raised. */
  unraised: number;
  /** Status changes, for callers that react to them. */
  changed: { personId: string; date: string; from: string | null; to: string }[];
}

interface Seat {
  positionId: string;
  gradeId: string;
  gradeCode: string | null;
  legalEntityId: string | null;
  departmentId: string;
  locationId: string | null;
  stateCode: string | null;
  locationCode: string | null;
  reportsToPositionId: string | null;
}

interface PositionVersion {
  positionId: string;
  from: string;
  to: string | null;
  gradeId: string;
  legalEntityId: string | null;
  departmentId: string;
  locationId: string | null;
  reportsToPositionId: string | null;
}

export type RosterAssignmentRow = typeof attendanceRosterAssignments.$inferSelect;

const covers = (row: { from: string; to: string | null }, date: string) =>
  row.from <= date && (row.to === null || row.to >= date);

/** Everything about the organisation the roster and seat lookups need, for a date range. */
export interface Directory {
  seatOf(personId: string, date: string): Seat | null;
  rosterOf(personId: string, seat: Seat, date: string): ResolvedRoster;
}

export interface ResolvedRoster {
  assignmentId: string | null;
  source: 'person' | 'team' | 'location' | 'grade' | 'default' | null;
  shift: ShiftTimes | null;
  offDays: OffDay[] | null;
}

export async function loadDirectory(
  s: ScopedSession,
  personIds: readonly string[],
  from: string,
  to: string,
): Promise<Directory> {
  const orgId = s.actor.orgId;
  const empRows =
    personIds.length === 0
      ? []
      : await s.tx
          .select({
            personId: employments.personId,
            positionId: employments.positionId,
            start: employments.startDate,
            end: employments.endDate,
          })
          .from(employments)
          .where(
            and(
              eq(employments.orgId, orgId),
              inArray(employments.personId, [...personIds]),
              lte(employments.startDate, to),
              or(isNull(employments.endDate), gte(employments.endDate, from)),
            ),
          );
  const versionRows = await s.tx
    .select({
      positionId: positionVersions.positionId,
      from: positionVersions.effectiveFrom,
      to: positionVersions.effectiveTo,
      gradeId: positionVersions.gradeId,
      legalEntityId: positionVersions.legalEntityId,
      departmentId: positionVersions.departmentId,
      locationId: positionVersions.locationId,
      reportsToPositionId: positionVersions.reportsToPositionId,
    })
    .from(positionVersions)
    .where(
      and(
        eq(positionVersions.orgId, orgId),
        lte(positionVersions.effectiveFrom, to),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, from)),
      ),
    );
  const gradeRows = await s.tx
    .select({ id: grades.id, code: grades.code })
    .from(grades)
    .where(eq(grades.orgId, orgId));
  const locationRows = await s.tx
    .select({ id: locations.id, stateCode: locations.stateCode, code: locations.code })
    .from(locations)
    .where(eq(locations.orgId, orgId));
  const assignments = await s.tx
    .select()
    .from(attendanceRosterAssignments)
    .where(
      and(
        eq(attendanceRosterAssignments.orgId, orgId),
        lte(attendanceRosterAssignments.effectiveFrom, addDays(to, 1)),
        or(
          isNull(attendanceRosterAssignments.effectiveTo),
          gte(attendanceRosterAssignments.effectiveTo, addDays(from, -1)),
        ),
      ),
    );
  const shiftRows = await s.tx
    .select({
      versionId: attendanceShiftVersions.id,
      shiftId: attendanceShiftVersions.shiftId,
      code: attendanceShifts.code,
      from: attendanceShiftVersions.effectiveFrom,
      to: attendanceShiftVersions.effectiveTo,
      start: attendanceShiftVersions.startTime,
      end: attendanceShiftVersions.endTime,
      breaks: attendanceShiftVersions.breaks,
    })
    .from(attendanceShiftVersions)
    .innerJoin(attendanceShifts, eq(attendanceShifts.id, attendanceShiftVersions.shiftId))
    .where(
      and(
        eq(attendanceShiftVersions.orgId, orgId),
        lte(attendanceShiftVersions.effectiveFrom, addDays(to, 1)),
        or(
          isNull(attendanceShiftVersions.effectiveTo),
          gte(attendanceShiftVersions.effectiveTo, addDays(from, -1)),
        ),
      ),
    );
  const patternRows = await s.tx
    .select({
      patternId: attendanceWeekPatternVersions.patternId,
      from: attendanceWeekPatternVersions.effectiveFrom,
      to: attendanceWeekPatternVersions.effectiveTo,
      offDays: attendanceWeekPatternVersions.offDays,
    })
    .from(attendanceWeekPatternVersions)
    .innerJoin(
      attendanceWeekPatterns,
      eq(attendanceWeekPatterns.id, attendanceWeekPatternVersions.patternId),
    )
    .where(
      and(
        eq(attendanceWeekPatternVersions.orgId, orgId),
        lte(attendanceWeekPatternVersions.effectiveFrom, addDays(to, 1)),
        or(
          isNull(attendanceWeekPatternVersions.effectiveTo),
          gte(attendanceWeekPatternVersions.effectiveTo, addDays(from, -1)),
        ),
      ),
    );

  const gradeCodes = new Map(gradeRows.map((g) => [g.id, g.code]));
  const states = new Map(locationRows.map((l) => [l.id, l.stateCode]));
  const placeCodes = new Map(locationRows.map((l) => [l.id, l.code]));
  const versionsByPosition = new Map<string, PositionVersion[]>();
  for (const v of versionRows) {
    const list = versionsByPosition.get(v.positionId) ?? [];
    list.push(v);
    versionsByPosition.set(v.positionId, list);
  }
  const versionAt = (positionId: string, date: string) =>
    versionsByPosition.get(positionId)?.find((v) => covers(v, date)) ?? null;
  const employmentsOf = new Map<string, typeof empRows>();
  for (const e of empRows) {
    const list = employmentsOf.get(e.personId) ?? [];
    list.push(e);
    employmentsOf.set(e.personId, list);
  }

  const seatOf = (personId: string, date: string): Seat | null => {
    const employment = employmentsOf
      .get(personId)
      ?.find((e) => e.start <= date && (e.end === null || e.end >= date));
    if (!employment) return null;
    const v = versionAt(employment.positionId, date);
    if (!v) return null;
    return {
      positionId: v.positionId,
      gradeId: v.gradeId,
      gradeCode: gradeCodes.get(v.gradeId) ?? null,
      legalEntityId: v.legalEntityId,
      departmentId: v.departmentId,
      locationId: v.locationId,
      stateCode: v.locationId ? (states.get(v.locationId) ?? null) : null,
      locationCode: v.locationId ? (placeCodes.get(v.locationId) ?? null) : null,
      reportsToPositionId: v.reportsToPositionId,
    };
  };

  const shiftVersions = shiftRows.map((r) => ({ ...r, breaks: r.breaks ?? [] }));
  const shiftAt = (shiftId: string, date: string): ShiftTimes | null => {
    const v = shiftVersions.find((x) => x.shiftId === shiftId && covers(x, date));
    return v
      ? { versionId: v.versionId, code: v.code, start: v.start, end: v.end, breaks: v.breaks }
      : null;
  };
  const patternAt = (patternId: string, date: string): OffDay[] | null => {
    const v = patternRows.find((x) => x.patternId === patternId && covers(x, date));
    return v ? (v.offDays ?? []) : null;
  };
  const pick = (type: RosterAssignmentRow['targetType'], target: string | null, date: string) =>
    assignments.find(
      (a) =>
        a.targetType === type &&
        a.targetId === target &&
        covers({ from: a.effectiveFrom, to: a.effectiveTo }, date),
    ) ?? null;

  const rosterOf = (personId: string, seat: Seat, date: string): ResolvedRoster => {
    let source: ResolvedRoster['source'] = null;
    let found = pick('person', personId, date);
    if (found) source = 'person';
    if (!found) {
      // The nearest seat above with a team assignment.
      const seen = new Set<string>([seat.positionId]);
      let cursor = seat.reportsToPositionId;
      while (cursor && !seen.has(cursor) && !found) {
        seen.add(cursor);
        found = pick('team', cursor, date);
        cursor = versionAt(cursor, date)?.reportsToPositionId ?? null;
      }
      if (found) source = 'team';
    }
    if (!found && seat.locationId) {
      found = pick('location', seat.locationId, date);
      if (found) source = 'location';
    }
    if (!found) {
      found = pick('grade', seat.gradeId, date);
      if (found) source = 'grade';
    }
    if (!found) {
      found = pick('default', null, date);
      if (found) source = 'default';
    }
    if (!found) return { assignmentId: null, source: null, shift: null, offDays: null };
    return {
      assignmentId: found.id,
      source,
      shift: shiftAt(found.shiftId, date),
      offDays: patternAt(found.weekPatternId, date),
    };
  };
  return { seatOf, rosterOf };
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** Marks a rest-day row among the day markers read with it; not a marker kind. */
const REST_GIVEN = 'rest_day_given';

export function validateRange(from: string, to: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) {
    throw new RangeError('errors.attendance.badRange');
  }
}

export async function orgTimeZone(s: ScopedSession): Promise<string> {
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return org?.timezone ?? 'Asia/Kolkata';
}

/** The system session on the caller's transaction, for derived writes the caller may not make. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

/**
 * Recomputes the daily records of `personIds` for `from`..`to` (at most 62 days) as of `now`.
 * Idempotent: a record is rewritten only when its inputs hash changed. Days after today are not
 * computed. Callers: punches, regularisation approval, roster and shift changes, the nightly job,
 * and the later leave/holiday/period packages.
 */
export async function recomputeDays(
  s: ScopedSession,
  input: RecomputeInput,
): Promise<RecomputeSummary> {
  const summary: RecomputeSummary = {
    written: 0,
    unchanged: 0,
    skipped: 0,
    unraised: 0,
    changed: [],
  };
  const personIds = [...new Set(input.personIds)];
  if (personIds.length === 0) return summary;
  validateRange(input.from, input.to);
  const at = input.now ?? clockNow();
  const timeZone = await orgTimeZone(s);
  const today = businessDate(timeZone, at);
  const to = input.to > today ? today : input.to;
  if (to < input.from) return summary;
  const days = eachDate(input.from, to);
  if (days.length > MAX_RANGE_DAYS) throw new RangeError('errors.attendance.rangeTooLong');
  const orgId = s.actor.orgId;

  const directory = await loadDirectory(s, personIds, input.from, to);
  const book = await policyBook(s);

  const windowFrom = new Date(dayStartMs(addDays(input.from, -1), timeZone));
  const windowTo = new Date(dayStartMs(addDays(to, 2), timeZone));
  const punchRows = await s.tx
    .select()
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, orgId),
        inArray(attendancePunches.personId, personIds),
        gte(attendancePunches.punchedAt, windowFrom),
        lte(attendancePunches.punchedAt, windowTo),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt));
  // Day markers, and the rest days given for weekly offs worked (each a weekly off itself), in one
  // round trip: pages that compute days count their queries.
  const marked = await s.tx
    .select({
      id: attendanceDayMarkers.id,
      personId: attendanceDayMarkers.personId,
      workDate: attendanceDayMarkers.workDate,
      kind: sql<string>`${attendanceDayMarkers.kind}::text`,
    })
    .from(attendanceDayMarkers)
    .where(
      and(
        eq(attendanceDayMarkers.orgId, orgId),
        inArray(attendanceDayMarkers.personId, personIds),
        gte(attendanceDayMarkers.workDate, input.from),
        lte(attendanceDayMarkers.workDate, to),
      ),
    )
    .unionAll(
      s.tx
        .select({
          id: attendanceRestDays.id,
          personId: attendanceRestDays.personId,
          workDate: attendanceRestDays.takenOn,
          kind: sql<string>`${REST_GIVEN}`,
        })
        .from(attendanceRestDays)
        .where(
          and(
            eq(attendanceRestDays.orgId, orgId),
            inArray(attendanceRestDays.personId, personIds),
            isNull(attendanceRestDays.cancelledAt),
            gte(attendanceRestDays.takenOn, input.from),
            lte(attendanceRestDays.takenOn, to),
          ),
        ),
    );
  const markerRows = marked.filter((m) => m.kind !== REST_GIVEN);
  const restGiven = new Set(
    marked.filter((m) => m.kind === REST_GIVEN).map((m) => `${m.personId}|${m.workDate}`),
  );
  const existingRows = await s.tx
    .select()
    .from(attendanceDailyRecords)
    .where(
      and(
        eq(attendanceDailyRecords.orgId, orgId),
        inArray(attendanceDailyRecords.personId, personIds),
        gte(attendanceDailyRecords.workDate, input.from),
        lte(attendanceDailyRecords.workDate, to),
      ),
    );
  const punchesBy = new Map<string, PunchInput[]>();
  for (const row of punchRows) {
    const list = punchesBy.get(row.personId) ?? [];
    list.push({
      id: row.id,
      at: row.punchedAt.toISOString(),
      direction: row.direction as PunchInput['direction'],
      kind: row.kind as PunchInput['kind'],
      source: row.source as PunchInput['source'],
      locationStatus: row.locationStatus as PunchInput['locationStatus'],
    });
    punchesBy.set(row.personId, list);
  }
  const markerBy = new Map<string, DayMarkerInput[]>();
  for (const m of markerRows) {
    const key = `${m.personId}|${m.workDate}`;
    const list = markerBy.get(key) ?? [];
    list.push({ id: m.id, kind: m.kind as DayMarkerInput['kind'] });
    markerBy.set(key, list);
  }
  const existing = new Map(existingRows.map((r) => [`${r.personId}|${r.workDate}`, r]));

  // Holidays: one provider call per distinct place of work; leave: one call for everyone.
  const placeKey = (seat: Seat) =>
    `${seat.legalEntityId ?? ''}|${seat.locationId ?? ''}|${seat.stateCode ?? ''}`;
  const places = new Map<string, Seat>();
  for (const personId of personIds) {
    for (const date of days) {
      const seat = directory.seatOf(personId, date);
      if (seat) places.set(placeKey(seat), seat);
    }
  }
  const holidayBy = new Map<string, Map<string, string>>();
  for (const [key, seat] of places) {
    const entries = await holidaysFor(s, {
      from: input.from,
      to,
      legalEntityId: seat.legalEntityId,
      locationId: seat.locationId,
      stateCode: seat.stateCode,
    });
    holidayBy.set(key, new Map(entries.map((e) => [e.date, e.label])));
  }
  const leaveRows = await leaveFor(s, { personIds, from: input.from, to });
  const leaveBy = new Map(leaveRows.map((l) => [`${l.personId}|${l.date}`, l]));

  const policyCache = new Map<string, GradePolicy | null>();
  const limitsCache = new Map<string, ReturnType<typeof readStatutoryLimits>>();

  for (const personId of personIds) {
    for (const date of days) {
      const seat = directory.seatOf(personId, date);
      if (!seat) {
        summary.skipped += 1;
        continue;
      }
      if (input.only === 'missing' && date !== today && existing.has(`${personId}|${date}`)) {
        summary.unchanged += 1;
        continue;
      }
      const policyKey = `${seat.gradeCode ?? ''}|${seat.locationCode ?? ''}|${date}`;
      if (!policyCache.has(policyKey))
        policyCache.set(policyKey, readGradePolicy(book, seat.gradeCode, date, seat.locationCode));
      const policy = policyCache.get(policyKey);
      if (!policy) {
        summary.skipped += 1;
        continue;
      }
      if (await isPeriodLocked(s, { personId, date })) {
        summary.skipped += 1;
        continue;
      }
      const limitsKey = `${seat.stateCode ?? ''}|${date}`;
      if (!limitsCache.has(limitsKey))
        limitsCache.set(limitsKey, readStatutoryLimits(book, date, seat.stateCode));

      const roster = directory.rosterOf(personId, seat, date);
      const previous = directory.rosterOf(personId, seat, addDays(date, -1)).shift;
      const next = directory.rosterOf(personId, seat, addDays(date, 1)).shift;
      const window = dayWindow({
        date,
        timeZone,
        shift: roster.shift,
        previousShift: previous,
        nextShift: next,
      });
      const dayInput: DayInput = {
        date,
        timeZone,
        now: at.toISOString(),
        shift: roster.shift,
        window,
        weeklyOff:
          restGiven.has(`${personId}|${date}`) ||
          (roster.offDays ? isWeeklyOff(date, roster.offDays) : false),
        holiday: (() => {
          const label = holidayBy.get(placeKey(seat))?.get(date);
          return label === undefined ? null : { label };
        })(),
        leave: (() => {
          const l = leaveBy.get(`${personId}|${date}`);
          return l ? { portion: l.portion, label: l.label } : null;
        })(),
        punches: (punchesBy.get(personId) ?? []).filter(
          (p) => p.at >= window.from && p.at < window.to,
        ),
        markers: markerBy.get(`${personId}|${date}`) ?? [],
        policy: policy.day,
        limits: limitsCache.get(limitsKey) ?? null,
      };
      const result = computeDay(dayInput);
      const hash = sha256(
        JSON.stringify({
          input: { ...dayInput, now: result.dependsOnNow ? dayInput.now : null },
          seat: [seat.legalEntityId, seat.departmentId, seat.gradeCode],
        }),
      );
      const before = existing.get(`${personId}|${date}`);
      if (before && before.inputHash === hash) {
        summary.unchanged += 1;
      } else {
        await writeRecord(
          s,
          {
            personId,
            date,
            seat,
            result,
            hash,
            shiftCode: roster.shift?.code ?? null,
            shiftVersionId: roster.shift?.versionId ?? null,
          },
          before ?? null,
        );
        summary.written += 1;
        if (!before || before.status !== result.status) {
          summary.changed.push({ personId, date, from: before?.status ?? null, to: result.status });
        }
      }
      if (result.offDayWork && !result.flags.includes('in_progress')) {
        const basis = await offDayBasis(s, personId, date, policy.holidayWork);
        if (basis)
          await raiseHolidayClaim(s, {
            personId,
            date,
            dayKind: result.offDayWork.kind,
            holidayLabel: result.holidayLabel,
            workedMinutes: result.offDayWork.workedMinutes,
            gradeCode: seat.gradeCode,
            legalEntityId: seat.legalEntityId,
            departmentId: seat.departmentId,
            policy: basis.policy,
            dutyRequestId: basis.dutyRequestId,
            at,
            onUnraisable: () => {
              summary.unraised += 1;
            },
          });
      }
    }
  }
  // Said here for every path: a check-out, a correction and the nightly run drop the summary.
  if (summary.unraised > 0)
    console.warn(
      `[attendance] holiday-work claim not raised org=${orgId} days=${summary.unraised}`,
    );
  return summary;
}

/**
 * What a worked weekly off or holiday can give a person. Unclassed: what their grade's policy says,
 * as before. Classed: nothing without a prior approval; an exempt person gets comp off and never pay,
 * whatever the grade says; an eligible person what the grade says.
 */
async function offDayBasis(
  s: ScopedSession,
  personId: string,
  date: string,
  policy: HolidayWorkPolicy,
): Promise<{ policy: HolidayWorkPolicy; dutyRequestId: string | null } | null> {
  const orgId = s.actor.orgId;
  const classed = (await overtimeClassesOn(s.tx, orgId, [personId], date)).get(personId);
  if (!classed) return { policy, dutyRequestId: null };
  const approvals = await countingDutyRequests(s, [personId], date, date);
  const dutyRequestId = approvals.get(`${personId}|${date}|off_day`)?.id;
  if (!dutyRequestId) return null;
  return {
    policy: classed.overtimeClass === 'exempt' ? { ...policy, outcome: 'comp_off' } : policy,
    dutyRequestId,
  };
}

async function writeRecord(
  s: ScopedSession,
  row: {
    personId: string;
    date: string;
    seat: Seat;
    result: DayResult;
    hash: string;
    shiftCode: string | null;
    shiftVersionId: string | null;
  },
  before: typeof attendanceDailyRecords.$inferSelect | null,
): Promise<void> {
  const { result, seat } = row;
  const values = {
    orgId: s.actor.orgId,
    personId: row.personId,
    workDate: row.date,
    legalEntityId: seat.legalEntityId,
    departmentId: seat.departmentId,
    gradeCode: seat.gradeCode,
    status: result.status,
    dayType: result.dayType,
    holidayLabel: result.holidayLabel,
    shiftCode: row.shiftCode,
    shiftVersionId: row.shiftVersionId,
    expectedMinutes: result.expectedMinutes,
    workedMinutes: result.workedMinutes,
    lateMinutes: result.lateMinutes,
    earlyMinutes: result.earlyMinutes,
    firstInAt: result.firstIn ? new Date(result.firstIn) : null,
    lastOutAt: result.lastOut ? new Date(result.lastOut) : null,
    autoCheckoutAt:
      result.autoCheckoutAt && !result.flags.includes('auto_checkout')
        ? new Date(result.autoCheckoutAt)
        : null,
    flags: result.flags,
    explanation: result.explanation,
    versionIds: result.versionIds,
    inputHash: row.hash,
    computedAt: new Date(),
  };
  const [saved] = await s.tx
    .insert(attendanceDailyRecords)
    .values(values)
    .onConflictDoUpdate({
      target: [
        attendanceDailyRecords.orgId,
        attendanceDailyRecords.personId,
        attendanceDailyRecords.workDate,
      ],
      set: values,
    })
    .returning({ id: attendanceDailyRecords.id });
  if (before && before.status !== result.status) {
    // A status change of an existing day is audited; the first computation of a day is not.
    await s.audit({
      action: 'attendance.record.status',
      entityType: AUDIT.record,
      entityId: saved!.id,
      before: { status: before.status },
      after: { status: result.status },
      metadata: { workDate: row.date, personId: row.personId },
    });
  }
}
