import { asc, eq } from '@solarhr/db/orm';
import { attendanceCodeSets } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { trustedSession } from './compute';
import { attendancePermissions as p } from './permissions';
import { can } from './person';
import {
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
 * once one is saved, all of them print the company's. A change is a new version from a date.
 */

export type CodeSetRow = typeof attendanceCodeSets.$inferSelect;

async function allSets(s: ScopedSession): Promise<CodeSetRow[]> {
  return s.tx
    .select()
    .from(attendanceCodeSets)
    .where(eq(attendanceCodeSets.orgId, s.actor.orgId))
    .orderBy(asc(attendanceCodeSets.effectiveFrom), asc(attendanceCodeSets.version));
}

/**
 * The set in force on a date; days before the first version use the first one (a code is how the
 * company writes attendance, not a rule that changes what a day was). Null when none was ever saved.
 */
export async function codeSetOn(s: ScopedSession, date: string): Promise<CodeSetRow | null> {
  const sets = await allSets(s);
  return [...sets].reverse().find((v) => v.effectiveFrom <= date) ?? sets[0] ?? null;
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
  if (latest && input.effectiveFrom < latest.effectiveFrom)
    throw new ConflictError('errors.attendance.versionOrder');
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
 * day is shown with the version in force on it; the legend is that of the last day asked for. Takes
 * people the caller has already been allowed to see: leave types are read as the system.
 */
export async function dayCodesFor(
  s: ScopedSession,
  query: { personIds: readonly string[]; from: string; to: string },
): Promise<DayCodes | null> {
  const sets = await allSets(s);
  if (sets.length === 0) return null;
  const on = (date: string) => [...sets].reverse().find((v) => v.effectiveFrom <= date) ?? sets[0]!;
  const leave = new Map<string, LeaveDayDetail[]>();
  for (const l of await leaveDetailFor(trustedSession(s), query)) {
    const key = `${l.personId}|${l.date}`;
    leave.set(key, [...(leave.get(key) ?? []), l]);
  }
  return {
    codes: on(query.to).codes,
    legend: legendOf(on(query.to).codes),
    of: (personId, date, day) =>
      codeForDay(on(date).codes, day, leave.get(`${personId}|${date}`) ?? []),
  };
}
