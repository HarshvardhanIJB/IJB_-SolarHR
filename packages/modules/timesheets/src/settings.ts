import { and, asc, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import {
  departments,
  employments,
  grades,
  legalEntities,
  people,
  positionVersions,
  timesheetFillers,
  timesheetSettings,
  timesheetWeeks,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { fillerRules, lockGrid, orgSettings, today, type Filler, type Settings } from './context';
import { timesheetPermissions as p } from './permissions';

/*
 * Who fills timesheets, how a week is laid out and when reminders go. Settings are data: a change
 * is audited. Weeks already started keep their dates.
 */

export interface Option {
  id: string;
  name: string;
}

export interface SettingsView extends Settings {
  fillers: Filler[];
  /** Weeks are stored: every one of them is on the present grid, so the start day stays. */
  weekStartFixed: boolean;
  options: {
    departments: Option[];
    grades: Option[];
    /** Seats in force today, by title and holder (also the "teams" of a project). */
    positions: Option[];
    legalEntities: Option[];
  };
}

export async function pickerOptions(s: ScopedSession): Promise<SettingsView['options']> {
  const orgId = s.actor.orgId;
  const on = await today(s);
  const dept = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, orgId))
    .orderBy(asc(departments.name));
  const grade = await s.tx
    .select({ id: grades.id, name: grades.code })
    .from(grades)
    .where(eq(grades.orgId, orgId))
    .orderBy(asc(grades.rank));
  const seats = await s.tx
    .select({
      id: positionVersions.positionId,
      title: positionVersions.title,
      holder: people.fullName,
    })
    .from(positionVersions)
    .leftJoin(
      employments,
      and(
        eq(employments.positionId, positionVersions.positionId),
        lte(employments.startDate, on),
        or(isNull(employments.endDate), gte(employments.endDate, on)),
      ),
    )
    .leftJoin(people, eq(people.id, employments.personId))
    .where(
      and(
        eq(positionVersions.orgId, orgId),
        lte(positionVersions.effectiveFrom, on),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, on)),
      ),
    )
    .orderBy(asc(positionVersions.title), asc(people.fullName));
  const entities = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, orgId))
    .orderBy(asc(legalEntities.legalName));
  return {
    departments: dept,
    grades: grade,
    positions: seats.map((x) => ({
      id: x.id,
      name: x.holder ? `${x.title} (${x.holder})` : x.title,
    })),
    legalEntities: entities,
  };
}

async function anyWeek(s: ScopedSession): Promise<boolean> {
  const [row] = await s.tx
    .select({ id: timesheetWeeks.id })
    .from(timesheetWeeks)
    .where(eq(timesheetWeeks.orgId, s.actor.orgId))
    .limit(1);
  return row !== undefined;
}

export async function getSettings(s: ScopedSession): Promise<SettingsView> {
  if (!hasPermission(s.actor, p['timesheets.settings.manage'])) throw new AccessDeniedError();
  return {
    ...(await orgSettings(s)),
    fillers: await fillerRules(s),
    weekStartFixed: await anyWeek(s),
    options: await pickerOptions(s),
  };
}

const whole = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;

export async function saveSettings(
  s: ScopedSession,
  input: Settings & { fillers: Filler[] },
): Promise<void> {
  if (!hasPermission(s.actor, p['timesheets.settings.manage'])) throw new AccessDeniedError();
  if (
    !whole(input.weekStartDay, 1, 7) ||
    !whole(input.maxDayMinutes, 60, 1440) ||
    !whole(input.toleranceMinutes, 0, 1440) ||
    !whole(input.remindAfterDays, 0, 30) ||
    !whole(input.remindApproverAfterDays, 0, 30)
  ) {
    throw new ValidationError('errors.timesheets.badSetting');
  }
  const options = await pickerOptions(s);
  const known = {
    department: new Set(options.departments.map((o) => o.id)),
    grade: new Set(options.grades.map((o) => o.id)),
    position: new Set(options.positions.map((o) => o.id)),
  };
  const fillers = [...new Map(input.fillers.map((f) => [`${f.kind}|${f.targetId}`, f])).values()];
  if (fillers.some((f) => !known[f.kind].has(f.targetId))) {
    throw new ValidationError('errors.timesheets.notFound');
  }
  // Waits for any save under way, and holds new ones until this one is done.
  await lockGrid(s, 'change');
  const before = { ...(await orgSettings(s)), fillers: await fillerRules(s) };
  // Reports and reminders find weeks by their first day, so stored weeks fix the start day.
  if (input.weekStartDay !== before.weekStartDay && (await anyWeek(s))) {
    throw new ValidationError('errors.timesheets.weekStartFixed');
  }
  const values = {
    weekStartDay: input.weekStartDay,
    maxDayMinutes: input.maxDayMinutes,
    toleranceMinutes: input.toleranceMinutes,
    remindAfterDays: input.remindAfterDays,
    remindApproverAfterDays: input.remindApproverAfterDays,
  };
  await s.tx
    .insert(timesheetSettings)
    .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: timesheetSettings.orgId,
      set: { ...values, updatedBy: s.actor.userId, updatedAt: new Date() },
    });
  await s.tx.delete(timesheetFillers).where(eq(timesheetFillers.orgId, s.actor.orgId));
  if (fillers.length > 0) {
    await s.tx.insert(timesheetFillers).values(
      fillers.map((f) => ({
        orgId: s.actor.orgId,
        kind: f.kind,
        targetId: f.targetId,
        createdBy: s.actor.userId,
      })),
    );
  }
  await s.audit({
    action: 'timesheets.settings.update',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    before,
    after: { ...values, fillers },
  });
}
