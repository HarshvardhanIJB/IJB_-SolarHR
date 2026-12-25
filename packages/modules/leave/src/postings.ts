import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceLocations,
  leaveRotationPostings,
  locations,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  distanceMeters,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT, POSTING_ENTITY } from './constants';
import { listLeaveTypes } from './leave-types';
import { leavePermissions as p } from './permissions';
import { orgToday, requireVisiblePerson, trustedSession } from './person';
import { reopen } from './reopen';
import { postingsResource } from './resources';
import { readLeaveSettings } from './settings';
import { addDays, isDate, readTypeRules } from './pure';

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
  /** Needed when the posting began longer ago than the settings allow without one. */
  reason?: string | null | undefined;
}

const REASON_MIN = 10;
const REASON_MAX = 500;
/** A posting that still stands, or may yet. */
const OPEN = ['pending', 'approved', 'sent_back'];

/** Nobody records, ends or approves their own posting: it earns them leave. */
async function refuseOwn(s: ScopedSession, personId: string): Promise<void> {
  const [row] = await trustedSession(s)
    .tx.select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  if (s.actor.userId && row?.userId === s.actor.userId) {
    throw new ValidationError('errors.leave.ownPosting');
  }
}

/**
 * Records a posting, which counts once a second person approves it. Needs `leave.settings.manage`;
 * a person has one posting at a time.
 */
export async function savePosting(
  s: ScopedSession,
  input: PostingInput,
  options: { now?: Date } = {},
): Promise<{ id: string }> {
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
  await refuseOwn(s, input.personId);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const reason = input.reason?.trim() || null;
  const allowed = (await readLeaveSettings(t)).postingBackdateDays ?? 0;
  const earliest = addDays(await orgToday(s, at), -allowed);
  if (
    input.fromDate < earliest &&
    (!reason || reason.length < REASON_MIN || reason.length > REASON_MAX)
  ) {
    throw new ValidationError('errors.leave.postingReason');
  }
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
        inArray(leaveRotationPostings.status, OPEN),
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
    personId: input.personId,
    siteLocationId: input.siteLocationId,
    baseLocationId: input.baseLocationId,
    fromDate: input.fromDate,
    toDate: input.toDate,
    reason,
    status: 'pending',
    legalEntityId: seat?.legalEntityId ?? null,
    departmentId: seat?.departmentId ?? null,
  });
  await s.audit({
    action: 'leave.posting.save',
    entityType: AUDIT.settings,
    entityId: row.id,
    after: { ...input, reason },
  });
  await submitForApproval(
    s,
    {
      entityType: POSTING_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: `Posting away from base, from ${input.fromDate}`,
      facts: {
        subjectId: input.personId,
        ...(seat?.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
        ...(seat?.departmentId ? { departmentId: seat.departmentId } : {}),
      },
    },
    { now: at },
  );
  return { id: row.id };
}

/** Sets the last day of an approved posting, which only ever takes days away. Needs `leave.settings.manage`. */
export async function endPosting(
  s: ScopedSession,
  input: { id: string; toDate: string },
): Promise<void> {
  if (!hasPermission(s.actor, p['leave.settings.manage'])) throw new AccessDeniedError();
  const row = await s.get(postingsResource, input.id);
  await refuseOwn(s, row.personId);
  if (row.status !== 'approved') throw new ConflictError('errors.leave.postingNotApproved');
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

/** Declares the posting approval once, at import. */
export function registerPostingApproval(): void {
  const current = async (t: ScopedSession, id: string) => {
    const [row] = await t.tx
      .select()
      .from(leaveRotationPostings)
      .where(and(eq(leaveRotationPostings.orgId, t.actor.orgId), eq(leaveRotationPostings.id, id)))
      .for('update');
    if (!row) throw new ValidationError('errors.leave.notFound');
    return reopen(row, () => t.update(postingsResource, id, { status: 'pending' }));
  };
  const close = async (
    t: ScopedSession,
    id: string,
    status: 'rejected' | 'sent_back' | 'withdrawn',
  ) => {
    if (status !== 'withdrawn') await current(t, id);
    await t.update(postingsResource, id, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: POSTING_ENTITY,
    subject: 'person',
    readPermission: p['leave.balance.read'],
    onApproved: async ({ trusted, request }) => {
      const row = await current(trusted, request.entityId);
      if (row.status !== 'pending') throw new ConflictError('errors.leave.notPending');
      await trusted.update(postingsResource, row.id, {
        status: 'approved',
        decidedAt: new Date(),
      });
      await trusted.audit({
        action: 'leave.posting.approve',
        entityType: AUDIT.settings,
        entityId: row.id,
        after: { personId: row.personId, fromDate: row.fromDate, toDate: row.toDate },
      });
    },
    onRejected: async ({ trusted, request }) => close(trusted, request.entityId, 'rejected'),
    onSentBack: async ({ trusted, request }) => close(trusted, request.entityId, 'sent_back'),
    onWithdrawn: async ({ trusted, request }) => close(trusted, request.entityId, 'withdrawn'),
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
  status: string;
  reason: string | null;
  approvalRequestId: string | null;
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
  const approvals = await t.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, POSTING_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a.id]));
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
      status: row.status,
      reason: row.reason,
      approvalRequestId: approvalOf.get(row.id) ?? null,
    };
  });
}
