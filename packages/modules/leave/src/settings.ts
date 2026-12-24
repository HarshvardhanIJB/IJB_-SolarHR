import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { leaveBaseLocations, leaveSettings, locations, people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { leavePermissions as p } from './permissions';
import { requireVisiblePerson, trustedSession } from './person';
import { baseLocationsResource } from './resources';
import { addDays, isDate } from './pure';

/*
 * The company's leave settings (leave year, absence alerts) and where each person is based. A seat
 * at another location than the base is a posting; the distance between the two places decides
 * whether it earns site rotation leave.
 */

export interface LeaveSettings {
  yearStartMonth: number;
  absenceAlertDays: number | null;
}

/** The settings in force; a company that never set any keeps the calendar year and no alerts. */
export async function readLeaveSettings(s: ScopedSession): Promise<LeaveSettings> {
  const [row] = await s.tx
    .select()
    .from(leaveSettings)
    .where(eq(leaveSettings.orgId, s.actor.orgId));
  return {
    yearStartMonth: row?.yearStartMonth ?? 1,
    absenceAlertDays: row?.absenceAlertDays ?? null,
  };
}

/** Needs `leave.settings.manage`. */
export async function saveLeaveSettings(
  s: ScopedSession,
  input: LeaveSettings,
): Promise<LeaveSettings> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  if (
    !Number.isInteger(input.yearStartMonth) ||
    input.yearStartMonth < 1 ||
    input.yearStartMonth > 12
  ) {
    throw new ValidationError('errors.leave.badMonth');
  }
  const days = input.absenceAlertDays;
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 90)) {
    throw new ValidationError('errors.leave.badAbsenceDays');
  }
  const t = trustedSession(s);
  const before = await readLeaveSettings(t);
  const [row] = await t.tx
    .insert(leaveSettings)
    .values({ orgId: s.actor.orgId, ...input, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: leaveSettings.orgId,
      set: { ...input, updatedBy: s.actor.userId, updatedAt: new Date() },
    })
    .returning({ id: leaveSettings.id });
  await s.audit({
    action: 'leave.settings.save',
    entityType: AUDIT.settings,
    entityId: row!.id,
    before: { ...before },
    after: { ...input },
  });
  return input;
}

export type BaseLocationRow = typeof leaveBaseLocations.$inferSelect;

/** The base location of each of `personIds` on a date (people without one are absent). */
export async function baseLocationsOn(
  t: ScopedSession,
  personIds: readonly string[],
  date: string,
): Promise<Map<string, BaseLocationRow>> {
  if (personIds.length === 0) return new Map();
  const rows = await t.tx
    .select()
    .from(leaveBaseLocations)
    .where(
      and(
        eq(leaveBaseLocations.orgId, t.actor.orgId),
        inArray(leaveBaseLocations.personId, [...personIds]),
      ),
    )
    .orderBy(asc(leaveBaseLocations.effectiveFrom));
  const out = new Map<string, BaseLocationRow>();
  for (const row of rows) {
    if (row.effectiveFrom <= date && (row.effectiveTo === null || row.effectiveTo >= date)) {
      out.set(row.personId, row);
    }
  }
  return out;
}

export interface BaseLocationView {
  id: string;
  personId: string;
  personName: string;
  locationId: string;
  locationName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/** Base locations in scope, newest first. Needs `leave.balance.read`. */
export async function listBaseLocations(s: ScopedSession): Promise<BaseLocationView[]> {
  const rows = await s.list(baseLocationsResource, {
    orderBy: [desc(leaveBaseLocations.effectiveFrom)],
    limit: 1000,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(eq(people.orgId, s.actor.orgId));
  const places = await t.tx
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(eq(locations.orgId, s.actor.orgId));
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const placeOf = new Map(places.map((n) => [n.id, n.name]));
  return rows.map((row) => ({
    id: row.id,
    personId: row.personId,
    personName: nameOf.get(row.personId) ?? '',
    locationId: row.locationId,
    locationName: placeOf.get(row.locationId) ?? '',
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
  }));
}

/** Records where a person is based from a date, closing the one before. Needs `leave.settings.manage`. */
export async function saveBaseLocation(
  s: ScopedSession,
  input: { personId: string; locationId: string; effectiveFrom: string },
): Promise<void> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  if (!isDate(input.effectiveFrom)) throw new ValidationError('errors.leave.badDate');
  await requireVisiblePerson(s, input.personId, p['leave.balance.read']);
  const t = trustedSession(s);
  const [place] = await t.tx
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, input.locationId)));
  if (!place) throw new NotFoundError();
  const mine = await t.tx
    .select()
    .from(leaveBaseLocations)
    .where(
      and(
        eq(leaveBaseLocations.orgId, s.actor.orgId),
        eq(leaveBaseLocations.personId, input.personId),
      ),
    )
    .orderBy(asc(leaveBaseLocations.effectiveFrom));
  const last = mine[mine.length - 1];
  if (last && last.effectiveFrom >= input.effectiveFrom) {
    throw new ValidationError('errors.leave.versionNotLater');
  }
  if (last && last.effectiveTo === null) {
    await t.tx
      .update(leaveBaseLocations)
      .set({ effectiveTo: addDays(input.effectiveFrom, -1), updatedBy: s.actor.userId })
      .where(eq(leaveBaseLocations.id, last.id));
  }
  const [row] = await t.tx
    .insert(leaveBaseLocations)
    .values({ orgId: s.actor.orgId, ...input, createdBy: s.actor.userId })
    .returning({ id: leaveBaseLocations.id });
  await s.audit({
    action: 'leave.base_location.save',
    entityType: AUDIT.settings,
    entityId: row!.id,
    after: { ...input },
  });
}
