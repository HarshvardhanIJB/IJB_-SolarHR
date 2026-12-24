import { and, desc, eq } from '@solarhr/db/orm';
import { attendanceLocations, leaveRotationPostings, locations, people } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  distanceMeters,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT } from './constants';
import { listLeaveTypes } from './leave-types';
import { leavePermissions as p } from './permissions';
import { orgToday, requireVisiblePerson, trustedSession } from './person';
import { postingsResource } from './resources';
import { isDate, readTypeRules } from './pure';

/*
 * Postings away from base, as HR records them: who, which site, which base, from and to. Site
 * rotation leave reads this record and nothing else. Where both places have coordinates the straight
 * line between them is shown beside the record, with a warning when it is under the policy's figure;
 * it never decides who earns leave. No home address is involved. Base location belongs with people or
 * the organisation and is kept in this record only until it lives there.
 */

interface Point {
  lat: number;
  lng: number;
}

/** A centre for each location that has one: attendance's boundary first, else its geofence. */
async function centres(t: ScopedSession): Promise<Map<string, Point>> {
  const rows = await t.tx
    .select({ id: locations.id, geofence: locations.geofence })
    .from(locations)
    .where(eq(locations.orgId, t.actor.orgId));
  const out = new Map<string, Point>();
  for (const row of rows) {
    const fence = row.geofence as
      { type: 'circle'; lat: number; lng: number } | { type: 'polygon'; points: Point[] } | null;
    if (!fence) continue;
    if (fence.type === 'circle') out.set(row.id, { lat: fence.lat, lng: fence.lng });
    else if (fence.points.length > 0) {
      const sum = fence.points.reduce((a, b) => ({ lat: a.lat + b.lat, lng: a.lng + b.lng }), {
        lat: 0,
        lng: 0,
      });
      out.set(row.id, { lat: sum.lat / fence.points.length, lng: sum.lng / fence.points.length });
    }
  }
  const boundaries = await t.tx
    .select()
    .from(attendanceLocations)
    .where(eq(attendanceLocations.orgId, t.actor.orgId));
  for (const b of boundaries) {
    out.set(b.locationId, { lat: Number(b.centreLat), lng: Number(b.centreLng) });
  }
  return out;
}

export interface PostingInput {
  personId: string;
  siteLocationId: string;
  baseLocationId: string;
  fromDate: string;
  toDate: string | null;
}

/** Records a posting. Needs `leave.settings.manage`; a person has one posting at a time. */
export async function savePosting(s: ScopedSession, input: PostingInput): Promise<{ id: string }> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  if (!isDate(input.fromDate) || (input.toDate !== null && !isDate(input.toDate))) {
    throw new ValidationError('errors.leave.badDate');
  }
  if (input.toDate !== null && input.toDate < input.fromDate) {
    throw new ValidationError('errors.leave.badRange');
  }
  if (input.siteLocationId === input.baseLocationId) {
    throw new ValidationError('errors.leave.postingAtBase');
  }
  await requireVisiblePerson(s, input.personId, p['leave.balance.read']);
  const t = trustedSession(s);
  const places = await t.tx
    .select({ id: locations.id })
    .from(locations)
    .where(eq(locations.orgId, s.actor.orgId));
  const known = new Set(places.map((x) => x.id));
  if (!known.has(input.siteLocationId) || !known.has(input.baseLocationId)) {
    throw new NotFoundError();
  }
  const mine = await t.tx
    .select()
    .from(leaveRotationPostings)
    .where(
      and(
        eq(leaveRotationPostings.orgId, s.actor.orgId),
        eq(leaveRotationPostings.personId, input.personId),
      ),
    );
  const overlaps = mine.some(
    (x) =>
      (x.toDate === null || x.toDate >= input.fromDate) &&
      (input.toDate === null || x.fromDate <= input.toDate),
  );
  if (overlaps) throw new ConflictError('errors.leave.postingOverlaps');
  const seat = (await loadDirectory(t, [input.personId], input.fromDate, input.fromDate)).seatOf(
    input.personId,
    input.fromDate,
  );
  const row = await s.create(postingsResource, {
    ...input,
    legalEntityId: seat?.legalEntityId ?? null,
    departmentId: seat?.departmentId ?? null,
  });
  await s.audit({
    action: 'leave.posting.save',
    entityType: AUDIT.settings,
    entityId: row.id,
    after: { ...input },
  });
  return { id: row.id };
}

/** Sets the last day of a posting. Needs `leave.settings.manage`. */
export async function endPosting(
  s: ScopedSession,
  input: { id: string; toDate: string },
): Promise<void> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  const row = await s.get(postingsResource, input.id);
  if (!isDate(input.toDate) || input.toDate < row.fromDate) {
    throw new ValidationError('errors.leave.badRange');
  }
  if (row.toDate !== null && input.toDate > row.toDate) {
    throw new ValidationError('errors.leave.badRange');
  }
  await s.update(postingsResource, row.id, { toDate: input.toDate });
  await s.audit({
    action: 'leave.posting.end',
    entityType: AUDIT.settings,
    entityId: row.id,
    before: { toDate: row.toDate },
    after: { toDate: input.toDate },
  });
}

export interface PostingView {
  id: string;
  personId: string;
  personName: string;
  siteName: string;
  baseName: string;
  fromDate: string;
  toDate: string | null;
  /** Straight line in whole kilometres, when both places have coordinates. */
  distanceKm: number | null;
  /** The policy's figure, when the line is under it. A hint only. */
  underKm: number | null;
}

/** Postings in scope, newest first. Needs `leave.balance.read`. */
export async function listPostings(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<PostingView[]> {
  const rows = await s.list(postingsResource, {
    orderBy: [desc(leaveRotationPostings.fromDate)],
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
  const points = await centres(t);
  const today = await orgToday(s, options.now ?? clockNow());
  const limits = (await listLeaveTypes(t, { asOf: today }))
    .map((x) => readTypeRules(x.version?.rules).rotation?.distanceKm)
    .filter((x): x is number => x !== undefined);
  const limit = limits.length > 0 ? Math.max(...limits) : null;
  return rows.map((row) => {
    const site = points.get(row.siteLocationId);
    const base = points.get(row.baseLocationId);
    const km = site && base ? Math.round(distanceMeters(base, site) / 1000) : null;
    return {
      id: row.id,
      personId: row.personId,
      personName: nameOf.get(row.personId) ?? '',
      siteName: placeOf.get(row.siteLocationId) ?? '',
      baseName: placeOf.get(row.baseLocationId) ?? '',
      fromDate: row.fromDate,
      toDate: row.toDate,
      distanceKm: km,
      underKm: km !== null && limit !== null && km < limit ? limit : null,
    };
  });
}
