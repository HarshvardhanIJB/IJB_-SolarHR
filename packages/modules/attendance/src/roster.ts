import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  attendanceLocations,
  attendanceRosterAssignments,
  attendanceShiftVersions,
  attendanceShifts,
  attendanceWeekPatternVersions,
  attendanceWeekPatterns,
  employments,
  grades,
  locations,
  people,
  positions,
} from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  businessDate,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT, ROSTER_TARGETS, type RosterTarget } from './constants';
import { orgTimeZone, recomputeDays } from './compute';
import { addDays, parseClock } from './engine';
import {
  locationsBoundaryResource,
  rosterResource,
  shiftsResource,
  weekPatternsResource,
} from './resources';

/*
 * Shifts, weekly-off patterns, rosters and location boundaries (ATT-03). Shifts and patterns are
 * definitions with effective-dated versions: changing a shift adds a version from a date, so past
 * days keep the times they were worked under. A roster assignment says who works which shift and
 * pattern from a date; assignments to the same target never overlap (database guard). Changing a
 * roster recomputes the affected days up to today.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

function checkDate(value: string): void {
  if (!DATE.test(value)) throw new ValidationError('errors.attendance.badDate');
}
function checkClock(value: string): number {
  try {
    return parseClock(value);
  } catch {
    throw new ValidationError('errors.attendance.badTime');
  }
}

// ---------------------------------------------------------------------------------------------
// Shifts

export interface ShiftBreakInput {
  start: string;
  end: string;
  paid: boolean;
}
export interface ShiftInput {
  /** Set to add a version to an existing shift. */
  id?: string | undefined;
  code: string;
  name: string;
  effectiveFrom: string;
  startTime: string;
  endTime: string;
  breaks: ShiftBreakInput[];
}

/** Minutes of a clock time measured from the shift start (wraps past midnight). */
function offsetFromStart(start: number, clock: number): number {
  return (clock - start + 1440) % 1440;
}

function validateShift(input: ShiftInput): void {
  checkDate(input.effectiveFrom);
  const start = checkClock(input.startTime);
  const end = checkClock(input.endTime);
  if (start === end) throw new ValidationError('errors.attendance.shiftLength');
  const span = offsetFromStart(start, end);
  const taken: [number, number][] = [];
  for (const b of input.breaks) {
    const from = offsetFromStart(start, checkClock(b.start));
    let to = offsetFromStart(start, checkClock(b.end));
    if (to === 0) to = 1440;
    if (to <= from || to > span || from >= span)
      throw new ValidationError('errors.attendance.breakOutside');
    for (const [a, z] of taken)
      if (from < z && to > a) throw new ValidationError('errors.attendance.breakOverlap');
    taken.push([from, to]);
  }
}

export interface ShiftView {
  id: string;
  code: string;
  name: string;
  active: boolean;
  versions: {
    id: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    startTime: string;
    endTime: string;
    breaks: ShiftBreakInput[];
    crossesMidnight: boolean;
  }[];
}

export async function listShifts(s: ScopedSession): Promise<ShiftView[]> {
  const shifts = await s.list(shiftsResource, { orderBy: [asc(attendanceShifts.code)] });
  if (shifts.length === 0) return [];
  const versions = await s.tx
    .select()
    .from(attendanceShiftVersions)
    .where(
      and(
        eq(attendanceShiftVersions.orgId, s.actor.orgId),
        inArray(
          attendanceShiftVersions.shiftId,
          shifts.map((x) => x.id),
        ),
      ),
    )
    .orderBy(desc(attendanceShiftVersions.effectiveFrom));
  return shifts.map((shift) => ({
    id: shift.id,
    code: shift.code,
    name: shift.name,
    active: shift.active,
    versions: versions
      .filter((v) => v.shiftId === shift.id)
      .map((v) => ({
        id: v.id,
        effectiveFrom: v.effectiveFrom,
        effectiveTo: v.effectiveTo,
        startTime: v.startTime,
        endTime: v.endTime,
        breaks: v.breaks,
        crossesMidnight: parseClock(v.endTime) <= parseClock(v.startTime),
      })),
  }));
}

/** Closes the shift version in force the day before `from` and inserts the new one. */
async function addShiftVersion(
  s: ScopedSession,
  shiftId: string,
  from: string,
  values: { startTime: string; endTime: string; breaks: ShiftBreakInput[] },
): Promise<void> {
  const t = attendanceShiftVersions;
  const rows = await s.tx
    .select()
    .from(t)
    .where(and(eq(t.orgId, s.actor.orgId), eq(t.shiftId, shiftId)));
  if (rows.some((r) => r.effectiveFrom >= from))
    throw new ConflictError('errors.attendance.versionOrder');
  const open = rows.find((r) => r.effectiveTo === null || r.effectiveTo >= from);
  if (open) {
    await s.tx
      .update(t)
      .set({ effectiveTo: addDays(from, -1), updatedBy: s.actor.userId })
      .where(eq(t.id, open.id));
  }
  await s.tx.insert(t).values({
    orgId: s.actor.orgId,
    shiftId,
    effectiveFrom: from,
    effectiveTo: null,
    ...values,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  });
}

/** Closes the pattern version in force the day before `from` and inserts the new one. */
async function addPatternVersion(
  s: ScopedSession,
  patternId: string,
  from: string,
  offDays: PatternInput['offDays'],
): Promise<void> {
  const t = attendanceWeekPatternVersions;
  const rows = await s.tx
    .select()
    .from(t)
    .where(and(eq(t.orgId, s.actor.orgId), eq(t.patternId, patternId)));
  if (rows.some((r) => r.effectiveFrom >= from))
    throw new ConflictError('errors.attendance.versionOrder');
  const open = rows.find((r) => r.effectiveTo === null || r.effectiveTo >= from);
  if (open) {
    await s.tx
      .update(t)
      .set({ effectiveTo: addDays(from, -1), updatedBy: s.actor.userId })
      .where(eq(t.id, open.id));
  }
  await s.tx.insert(t).values({
    orgId: s.actor.orgId,
    patternId,
    effectiveFrom: from,
    effectiveTo: null,
    offDays,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  });
}

export async function saveShift(
  s: ScopedSession,
  input: ShiftInput,
  options: { recompute?: boolean } = {},
): Promise<{ id: string }> {
  if (!CODE.test(input.code)) throw new ValidationError('errors.attendance.badCode');
  if (!input.name.trim() || input.name.length > 80)
    throw new ValidationError('errors.attendance.badName');
  validateShift(input);
  let shiftId = input.id;
  if (!shiftId) {
    const [taken] = await s.tx
      .select({ id: attendanceShifts.id })
      .from(attendanceShifts)
      .where(and(eq(attendanceShifts.orgId, s.actor.orgId), eq(attendanceShifts.code, input.code)));
    if (taken) throw new ConflictError('errors.attendance.codeTaken');
    const created = await s.create(shiftsResource, {
      code: input.code,
      name: input.name.trim(),
      active: true,
    });
    shiftId = created.id;
    await s.tx.insert(attendanceShiftVersions).values({
      orgId: s.actor.orgId,
      shiftId,
      effectiveFrom: input.effectiveFrom,
      startTime: input.startTime,
      endTime: input.endTime,
      breaks: input.breaks,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    });
  } else {
    const existing = await s.get(shiftsResource, shiftId);
    await s.update(shiftsResource, existing.id, { name: input.name.trim() });
    await addShiftVersion(s, shiftId, input.effectiveFrom, {
      startTime: input.startTime,
      endTime: input.endTime,
      breaks: input.breaks,
    });
    await s.audit({
      action: 'attendance.shift.version',
      entityType: AUDIT.shift,
      entityId: shiftId,
      after: {
        effectiveFrom: input.effectiveFrom,
        startTime: input.startTime,
        endTime: input.endTime,
      },
    });
  }
  if (options.recompute !== false) await recomputeAssigned(s, { from: input.effectiveFrom });
  return { id: shiftId };
}

export async function setShiftActive(s: ScopedSession, id: string, active: boolean): Promise<void> {
  const shift = await s.get(shiftsResource, id);
  if (!active) {
    const today = businessDate(await orgTimeZone(s), clockNow());
    const [inUse] = await s.tx
      .select({ id: attendanceRosterAssignments.id })
      .from(attendanceRosterAssignments)
      .where(
        and(
          eq(attendanceRosterAssignments.orgId, s.actor.orgId),
          eq(attendanceRosterAssignments.shiftId, shift.id),
          or(
            isNull(attendanceRosterAssignments.effectiveTo),
            gte(attendanceRosterAssignments.effectiveTo, today),
          ),
        ),
      );
    if (inUse) throw new ConflictError('errors.attendance.inUse');
  }
  await s.update(shiftsResource, shift.id, { active });
}

// ---------------------------------------------------------------------------------------------
// Weekly-off patterns

export interface PatternInput {
  id?: string | undefined;
  code: string;
  name: string;
  effectiveFrom: string;
  offDays: { weekday: number; weeks: number[] | null }[];
}

function validatePattern(input: PatternInput): void {
  checkDate(input.effectiveFrom);
  const seen = new Set<number>();
  for (const off of input.offDays) {
    if (!Number.isInteger(off.weekday) || off.weekday < 0 || off.weekday > 6) {
      throw new ValidationError('errors.attendance.badWeekday');
    }
    if (seen.has(off.weekday)) throw new ValidationError('errors.attendance.badWeekday');
    seen.add(off.weekday);
    if (
      off.weeks !== null &&
      (off.weeks.length === 0 || off.weeks.some((w) => !Number.isInteger(w) || w < 1 || w > 5))
    ) {
      throw new ValidationError('errors.attendance.badWeeks');
    }
  }
}

export interface PatternView {
  id: string;
  code: string;
  name: string;
  active: boolean;
  versions: {
    id: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    offDays: PatternInput['offDays'];
  }[];
}

export async function listPatterns(s: ScopedSession): Promise<PatternView[]> {
  const patterns = await s.list(weekPatternsResource, {
    orderBy: [asc(attendanceWeekPatterns.code)],
  });
  if (patterns.length === 0) return [];
  const versions = await s.tx
    .select()
    .from(attendanceWeekPatternVersions)
    .where(
      and(
        eq(attendanceWeekPatternVersions.orgId, s.actor.orgId),
        inArray(
          attendanceWeekPatternVersions.patternId,
          patterns.map((x) => x.id),
        ),
      ),
    )
    .orderBy(desc(attendanceWeekPatternVersions.effectiveFrom));
  return patterns.map((pattern) => ({
    id: pattern.id,
    code: pattern.code,
    name: pattern.name,
    active: pattern.active,
    versions: versions
      .filter((v) => v.patternId === pattern.id)
      .map((v) => ({
        id: v.id,
        effectiveFrom: v.effectiveFrom,
        effectiveTo: v.effectiveTo,
        offDays: v.offDays,
      })),
  }));
}

export async function savePattern(
  s: ScopedSession,
  input: PatternInput,
  options: { recompute?: boolean } = {},
): Promise<{ id: string }> {
  if (!CODE.test(input.code)) throw new ValidationError('errors.attendance.badCode');
  if (!input.name.trim() || input.name.length > 80)
    throw new ValidationError('errors.attendance.badName');
  validatePattern(input);
  let id = input.id;
  if (!id) {
    const [taken] = await s.tx
      .select({ id: attendanceWeekPatterns.id })
      .from(attendanceWeekPatterns)
      .where(
        and(
          eq(attendanceWeekPatterns.orgId, s.actor.orgId),
          eq(attendanceWeekPatterns.code, input.code),
        ),
      );
    if (taken) throw new ConflictError('errors.attendance.codeTaken');
    const created = await s.create(weekPatternsResource, {
      code: input.code,
      name: input.name.trim(),
      active: true,
    });
    id = created.id;
    await s.tx.insert(attendanceWeekPatternVersions).values({
      orgId: s.actor.orgId,
      patternId: id,
      effectiveFrom: input.effectiveFrom,
      offDays: input.offDays,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    });
  } else {
    const existing = await s.get(weekPatternsResource, id);
    await s.update(weekPatternsResource, existing.id, { name: input.name.trim() });
    await addPatternVersion(s, id, input.effectiveFrom, input.offDays);
    await s.audit({
      action: 'attendance.week_pattern.version',
      entityType: AUDIT.pattern,
      entityId: id,
      after: { effectiveFrom: input.effectiveFrom, offDays: input.offDays },
    });
  }
  if (options.recompute !== false) await recomputeAssigned(s, { from: input.effectiveFrom });
  return { id };
}

// ---------------------------------------------------------------------------------------------
// Roster assignments

export interface RosterInput {
  targetType: RosterTarget;
  targetId: string | null;
  shiftId: string;
  weekPatternId: string;
  effectiveFrom: string;
  effectiveTo?: string | null | undefined;
  note?: string | null | undefined;
  /** Close an open-ended assignment of the same target the day before instead of refusing. */
  replace?: boolean | undefined;
}

export interface RosterView {
  id: string;
  targetType: RosterTarget;
  targetId: string | null;
  targetName: string;
  shiftId: string;
  shiftCode: string;
  weekPatternId: string;
  patternCode: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string | null;
}

export async function listRoster(s: ScopedSession): Promise<RosterView[]> {
  const rows = await s.list(rosterResource, {
    orderBy: [
      asc(attendanceRosterAssignments.targetType),
      desc(attendanceRosterAssignments.effectiveFrom),
    ],
  });
  const [shiftRows, patternRows, peopleRows, locationRows, gradeRows, positionRows] =
    await Promise.all([
      s.tx
        .select({ id: attendanceShifts.id, code: attendanceShifts.code })
        .from(attendanceShifts)
        .where(eq(attendanceShifts.orgId, s.actor.orgId)),
      s.tx
        .select({ id: attendanceWeekPatterns.id, code: attendanceWeekPatterns.code })
        .from(attendanceWeekPatterns)
        .where(eq(attendanceWeekPatterns.orgId, s.actor.orgId)),
      s.tx
        .select({ id: people.id, name: people.fullName })
        .from(people)
        .where(eq(people.orgId, s.actor.orgId)),
      s.tx
        .select({ id: locations.id, name: locations.name })
        .from(locations)
        .where(eq(locations.orgId, s.actor.orgId)),
      s.tx
        .select({ id: grades.id, name: grades.code })
        .from(grades)
        .where(eq(grades.orgId, s.actor.orgId)),
      s.tx
        .select({ id: positions.id, code: positions.code, holder: people.fullName })
        .from(positions)
        .leftJoin(
          employments,
          and(eq(employments.positionId, positions.id), isNull(employments.endDate)),
        )
        .leftJoin(people, eq(people.id, employments.personId))
        .where(eq(positions.orgId, s.actor.orgId)),
    ]);
  const shiftCode = new Map(shiftRows.map((r) => [r.id, r.code]));
  const patternCode = new Map(patternRows.map((r) => [r.id, r.code]));
  const names = new Map<string, string>();
  for (const r of peopleRows) names.set(r.id, r.name);
  for (const r of locationRows) names.set(r.id, r.name);
  for (const r of gradeRows) names.set(r.id, r.name);
  for (const r of positionRows) names.set(r.id, r.holder ? `${r.holder} (${r.code})` : r.code);
  return rows.map((row) => ({
    id: row.id,
    targetType: row.targetType as RosterTarget,
    targetId: row.targetId,
    targetName: row.targetId ? (names.get(row.targetId) ?? '') : '',
    shiftId: row.shiftId,
    shiftCode: shiftCode.get(row.shiftId) ?? '',
    weekPatternId: row.weekPatternId,
    patternCode: patternCode.get(row.weekPatternId) ?? '',
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    note: row.note,
  }));
}

export async function assignRoster(
  s: ScopedSession,
  input: RosterInput,
  options: { recompute?: boolean } = {},
): Promise<{ id: string }> {
  if (!ROSTER_TARGETS.includes(input.targetType))
    throw new ValidationError('errors.attendance.badTarget');
  if ((input.targetType === 'default') !== (input.targetId === null)) {
    throw new ValidationError('errors.attendance.badTarget');
  }
  checkDate(input.effectiveFrom);
  if (input.effectiveTo) {
    checkDate(input.effectiveTo);
    if (input.effectiveTo < input.effectiveFrom)
      throw new ValidationError('errors.attendance.badRange');
  }
  await s.get(shiftsResource, input.shiftId);
  await s.get(weekPatternsResource, input.weekPatternId);
  const sameTarget = and(
    eq(attendanceRosterAssignments.orgId, s.actor.orgId),
    eq(attendanceRosterAssignments.targetType, input.targetType),
    input.targetId === null
      ? isNull(attendanceRosterAssignments.targetId)
      : eq(attendanceRosterAssignments.targetId, input.targetId),
  );
  const rows = await s.tx.select().from(attendanceRosterAssignments).where(sameTarget);
  const to = input.effectiveTo ?? null;
  const overlapping = rows.filter(
    (r) =>
      r.effectiveFrom <= (to ?? '9999-12-31') &&
      (r.effectiveTo === null || r.effectiveTo >= input.effectiveFrom),
  );
  if (overlapping.length > 0) {
    const closable =
      input.replace === true &&
      overlapping.length === 1 &&
      overlapping[0]!.effectiveTo === null &&
      overlapping[0]!.effectiveFrom < input.effectiveFrom;
    if (!closable) throw new ConflictError('errors.attendance.rosterOverlap');
    await s.update(rosterResource, overlapping[0]!.id, {
      effectiveTo: addDays(input.effectiveFrom, -1),
    });
  }
  const created = await s.create(rosterResource, {
    targetType: input.targetType,
    targetId: input.targetId,
    shiftId: input.shiftId,
    weekPatternId: input.weekPatternId,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: to,
    note: input.note?.trim() || null,
  });
  if (options.recompute !== false) {
    await recomputeAssigned(s, {
      from: input.effectiveFrom,
      ...(input.targetType === 'person' && input.targetId ? { personId: input.targetId } : {}),
    });
  }
  return { id: created.id };
}

/** Ends an assignment on a date (inclusive). */
export async function endRoster(s: ScopedSession, id: string, effectiveTo: string): Promise<void> {
  checkDate(effectiveTo);
  const row = await s.get(rosterResource, id);
  if (effectiveTo < row.effectiveFrom) throw new ValidationError('errors.attendance.badRange');
  await s.update(rosterResource, row.id, { effectiveTo });
  await recomputeAssigned(s, {
    from: addDays(effectiveTo, 1),
    ...(row.targetType === 'person' && row.targetId ? { personId: row.targetId } : {}),
  });
}

/** Most people recomputed inside the request; larger sets are picked up by the nightly job. */
const INLINE_RECOMPUTE_PEOPLE = 200;

/** Recomputes the days a roster, shift or pattern change reaches, up to today and at most 62 days. */
async function recomputeAssigned(
  s: ScopedSession,
  scope: { from: string; personId?: string },
): Promise<void> {
  const timeZone = await orgTimeZone(s);
  const today = businessDate(timeZone, clockNow());
  if (scope.from > today) return;
  const earliest = addDays(today, -61);
  const from = scope.from < earliest ? earliest : scope.from;
  let ids: string[];
  if (scope.personId) ids = [scope.personId];
  else {
    const rows = await s.tx
      .selectDistinct({ id: employments.personId })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, s.actor.orgId),
          lte(employments.startDate, today),
          or(isNull(employments.endDate), gte(employments.endDate, from)),
        ),
      );
    ids = rows.map((r) => r.id);
  }
  if (ids.length === 0 || ids.length > INLINE_RECOMPUTE_PEOPLE) return;
  await recomputeDays(s, { personIds: ids, from, to: today });
}

// ---------------------------------------------------------------------------------------------
// Location boundaries

export interface BoundaryView {
  locationId: string;
  code: string;
  name: string;
  city: string;
  /** `own`: set here; `core`: read from the location record; `none`. */
  source: 'own' | 'core' | 'none';
  centreLat: number | null;
  centreLng: number | null;
  radiusM: number | null;
}

export async function listBoundaries(s: ScopedSession): Promise<BoundaryView[]> {
  const [locs, own] = await Promise.all([
    s.tx
      .select({
        id: locations.id,
        code: locations.code,
        name: locations.name,
        city: locations.city,
        geofence: locations.geofence,
      })
      .from(locations)
      .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.active, true)))
      .orderBy(asc(locations.name)),
    s.list(locationsBoundaryResource),
  ]);
  const mine = new Map(own.map((r) => [r.locationId, r]));
  return locs.map((l) => {
    const row = mine.get(l.id);
    const fence = l.geofence as {
      type?: string;
      lat?: number;
      lng?: number;
      radiusM?: number;
    } | null;
    if (row) {
      return {
        locationId: l.id,
        code: l.code,
        name: l.name,
        city: l.city,
        source: 'own' as const,
        centreLat: row.centreLat,
        centreLng: row.centreLng,
        radiusM: row.radiusM,
      };
    }
    if (
      fence?.type === 'circle' &&
      fence.lat !== undefined &&
      fence.lng !== undefined &&
      fence.radiusM !== undefined
    ) {
      return {
        locationId: l.id,
        code: l.code,
        name: l.name,
        city: l.city,
        source: 'core' as const,
        centreLat: fence.lat,
        centreLng: fence.lng,
        radiusM: fence.radiusM,
      };
    }
    return {
      locationId: l.id,
      code: l.code,
      name: l.name,
      city: l.city,
      source: 'none' as const,
      centreLat: null,
      centreLng: null,
      radiusM: null,
    };
  });
}

export async function saveBoundary(
  s: ScopedSession,
  input: { locationId: string; centreLat: number; centreLng: number; radiusM: number },
): Promise<void> {
  if (!Number.isFinite(input.centreLat) || Math.abs(input.centreLat) > 90)
    throw new ValidationError('errors.attendance.badCoordinates');
  if (!Number.isFinite(input.centreLng) || Math.abs(input.centreLng) > 180)
    throw new ValidationError('errors.attendance.badCoordinates');
  if (!Number.isInteger(input.radiusM) || input.radiusM <= 0)
    throw new ValidationError('errors.attendance.badRadius');
  const [location] = await s.tx
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, input.locationId)));
  if (!location) throw new NotFoundError();
  const [existing] = await s.tx
    .select({ id: attendanceLocations.id })
    .from(attendanceLocations)
    .where(
      and(
        eq(attendanceLocations.orgId, s.actor.orgId),
        eq(attendanceLocations.locationId, input.locationId),
      ),
    );
  // Coordinates are work-location data (not personal); the audit row names the change, not the numbers.
  if (existing) {
    await s.update(locationsBoundaryResource, existing.id, {
      centreLat: input.centreLat,
      centreLng: input.centreLng,
      radiusM: input.radiusM,
    });
  } else {
    await s.create(locationsBoundaryResource, {
      locationId: input.locationId,
      centreLat: input.centreLat,
      centreLng: input.centreLng,
      radiusM: input.radiusM,
    });
  }
}

export interface RosterTargets {
  people: { id: string; name: string }[];
  positions: { id: string; label: string }[];
  locations: { id: string; name: string }[];
  grades: { id: string; name: string }[];
}

/** What a roster assignment can point at, for the assign form. Needs the roster permission. */
export async function rosterTargets(s: ScopedSession): Promise<RosterTargets> {
  await s.list(shiftsResource, { limit: 1 });
  const [peopleRows, locationRows, gradeRows, positionRows] = await Promise.all([
    s.tx
      .select({ id: people.id, name: people.fullName })
      .from(people)
      .where(and(eq(people.orgId, s.actor.orgId), eq(people.active, true)))
      .orderBy(asc(people.fullName)),
    s.tx
      .select({ id: locations.id, name: locations.name })
      .from(locations)
      .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.active, true)))
      .orderBy(asc(locations.name)),
    s.tx
      .select({ id: grades.id, name: grades.code })
      .from(grades)
      .where(and(eq(grades.orgId, s.actor.orgId), eq(grades.active, true)))
      .orderBy(asc(grades.rank)),
    s.tx
      .select({ id: positions.id, code: positions.code, holder: people.fullName })
      .from(positions)
      .innerJoin(
        employments,
        and(eq(employments.positionId, positions.id), isNull(employments.endDate)),
      )
      .innerJoin(people, eq(people.id, employments.personId))
      .where(eq(positions.orgId, s.actor.orgId))
      .orderBy(asc(people.fullName)),
  ]);
  return {
    people: peopleRows,
    locations: locationRows,
    grades: gradeRows,
    positions: positionRows.map((r) => ({ id: r.id, label: `${r.holder} (${r.code})` })),
  };
}
