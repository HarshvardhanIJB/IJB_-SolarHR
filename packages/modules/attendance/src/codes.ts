import { and, asc, desc, eq } from '@solarhr/db/orm';
import { attendanceCodeSets, periodClosePeriods } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  businessDate,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT } from './constants';
import { orgTimeZone, trustedSession } from './compute';
import { attendancePermissions as p } from './permissions';
import { can } from './person';
import {
  DEFAULT_DAY_CODES,
  codeForDay,
  legendOf,
  validateDayCodes,
  type CodedDay,
  type DayCode,
  type LeaveDayDetail,
} from './pure/day-codes';
import { leaveDetailFor } from './seams';

/*
 * The company's day codes. Until a set is saved, every screen and file prints what it always has;
 * a saved set applies from its date, and earlier days keep what they had. A change is a new version
 * from a later date, so nothing already printed is restated.
 */

export type CodeSetRow = typeof attendanceCodeSets.$inferSelect;

async function allSets(s: ScopedSession): Promise<CodeSetRow[]> {
  return s.tx
    .select()
    .from(attendanceCodeSets)
    .where(eq(attendanceCodeSets.orgId, s.actor.orgId))
    .orderBy(asc(attendanceCodeSets.effectiveFrom), asc(attendanceCodeSets.version));
}

/** The set in force on a date; null before the first version and when none was ever saved. */
export async function codeSetOn(s: ScopedSession, date: string): Promise<CodeSetRow | null> {
  return inForce(await allSets(s), date) ?? null;
}

const inForce = (sets: readonly CodeSetRow[], date: string): CodeSetRow | undefined =>
  [...sets].reverse().find((v) => v.effectiveFrom <= date);

/** The codes of any date: the version in force on it, the default set before the first. */
export async function codesByDate(s: ScopedSession): Promise<(date: string) => readonly DayCode[]> {
  const sets = await allSets(s);
  return (date) => inForce(sets, date)?.codes ?? DEFAULT_DAY_CODES;
}

/** The last day of any closed period, or null. */
async function closedThrough(s: ScopedSession): Promise<string | null> {
  const [row] = await s.tx
    .select({ to: periodClosePeriods.toDate })
    .from(periodClosePeriods)
    .where(
      and(eq(periodClosePeriods.orgId, s.actor.orgId), eq(periodClosePeriods.status, 'closed')),
    )
    .orderBy(desc(periodClosePeriods.toDate))
    .limit(1);
  return row?.to ?? null;
}

/** Every version, newest first. Needs `attendance.policy.read` or `attendance.code.manage`. */
export async function listCodeSets(s: ScopedSession): Promise<CodeSetRow[]> {
  if (!can(s, p['attendance.policy.read']) && !can(s, p['attendance.code.manage']))
    throw new AccessDeniedError();
  return (await allSets(s)).reverse();
}

/** Saves a new version of the codes. Needs `attendance.code.manage`. */
export async function saveCodeSet(
  s: ScopedSession,
  input: { effectiveFrom: string; codes: readonly DayCode[] },
): Promise<CodeSetRow> {
  if (!can(s, p['attendance.code.manage'])) throw new AccessDeniedError();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError('errors.attendance.badDate');
  const codes = input.codes.map((c) => ({
    situation: c.situation,
    code: c.code.trim(),
    name: c.name.trim(),
  }));
  if (codes.length > 100 || validateDayCodes(codes).length > 0)
    throw new ValidationError('errors.attendance.badCodes');
  const latest = (await allSets(s)).at(-1);
  if (latest) {
    // A version that has begun has been used; one still to come may be saved again on its date.
    const begun = latest.effectiveFrom <= businessDate(await orgTimeZone(s), clockNow());
    if (
      input.effectiveFrom < latest.effectiveFrom ||
      (begun && input.effectiveFrom === latest.effectiveFrom)
    )
      throw new ConflictError('errors.attendance.versionOrder');
    const closed = await closedThrough(s);
    if (closed && input.effectiveFrom <= closed)
      throw new ConflictError('errors.attendance.codesClosed');
  }
  const [row] = await s.tx
    .insert(attendanceCodeSets)
    .values({
      orgId: s.actor.orgId,
      version: Math.max(0, ...(await allSets(s)).map((v) => v.version)) + 1,
      effectiveFrom: input.effectiveFrom,
      codes,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: latest ? 'attendance.code_set.changed' : 'attendance.code_set.added',
    entityType: AUDIT.codeSet,
    entityId: row!.id,
    after: { version: row!.version, effectiveFrom: row!.effectiveFrom },
  });
  return row!;
}

export interface DayCodes {
  codes: DayCode[];
  legend: { code: string; name: string }[];
  of(personId: string, date: string, day: CodedDay): DayCode | null;
}

/**
 * The company's codes for the days of some people, or null while the company has saved none. Each
 * day is shown with the version in force on it, and a day before the first version has no company
 * code; the legend is that of the last day asked for. Takes
 * people the caller has already been allowed to see: leave types are read as the system.
 */
export async function dayCodesFor(
  s: ScopedSession,
  query: { personIds: readonly string[]; from: string; to: string },
): Promise<DayCodes | null> {
  const sets = await allSets(s);
  if (sets.length === 0) return null;
  const leave = new Map<string, LeaveDayDetail[]>();
  for (const l of await leaveDetailFor(trustedSession(s), query)) {
    const key = `${l.personId}|${l.date}`;
    leave.set(key, [...(leave.get(key) ?? []), l]);
  }
  return {
    codes: inForce(sets, query.to)?.codes ?? [...DEFAULT_DAY_CODES],
    legend: legendOf(inForce(sets, query.to)?.codes ?? DEFAULT_DAY_CODES),
    of: (personId, date, day) => {
      const set = inForce(sets, date);
      return set ? codeForDay(set.codes, day, leave.get(`${personId}|${date}`) ?? []) : null;
    },
  };
}
