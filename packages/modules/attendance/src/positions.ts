import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  attendanceDayMarkers,
  attendanceLocationNotices,
  attendanceLocationSettings,
  attendancePositions,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  type Geofence,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import {
  AUDIT,
  LOCATION_NOTICE_VERSION,
  MAX_LOCATION_RETENTION_DAYS,
  type PresenceKind,
} from './constants';
import { attendancePermissions as p } from './permissions';
import { can, ownPerson } from './person';
import type { CapturePolicy } from './policy';
import { locationSettingsResource } from './resources';

/*
 * Where punches and check-ins are made. A position is personal data: it is stored only when the
 * policy checks location, never for work from home (that is the person's home), and only after the
 * person has accepted the notice naming who sees it and how long it is kept. It never decides
 * anything: the inside, outside and unavailable rules are punch.ts's. Coordinates are written
 * without the audited helpers on purpose, so they never reach the audit log.
 */

export interface DevicePosition {
  lat: number;
  lng: number;
  accuracyM: number;
}

/** True when the policy and the kind of presence allow a position to be kept at all. */
export function keepsPosition(capture: CapturePolicy, kind: PresenceKind): boolean {
  return capture.locationCheck !== 'off' && kind !== 'wfh';
}

export async function retentionDaysOf(s: ScopedSession): Promise<number | null> {
  const [row] = await s.tx
    .select({ days: attendanceLocationSettings.retentionDays })
    .from(attendanceLocationSettings)
    .where(eq(attendanceLocationSettings.orgId, s.actor.orgId));
  return row?.days ?? null;
}

export interface NoticeState {
  /** Null when no period is set: nothing is then stored, and there is nothing to accept. */
  retentionDays: number | null;
  version: string;
  accepted: boolean;
}

/** The notice in force and whether the person's latest acceptance is of this wording and period. */
export async function noticeState(s: ScopedSession, personId: string): Promise<NoticeState> {
  // One read: the period, beside the person's latest acceptance where there is one.
  const [row] = await s.tx
    .select({
      retentionDays: attendanceLocationSettings.retentionDays,
      version: attendanceLocationNotices.textVersion,
      days: attendanceLocationNotices.retentionDays,
    })
    .from(attendanceLocationSettings)
    .leftJoin(
      attendanceLocationNotices,
      and(
        eq(attendanceLocationNotices.orgId, attendanceLocationSettings.orgId),
        eq(attendanceLocationNotices.personId, personId),
      ),
    )
    .where(eq(attendanceLocationSettings.orgId, s.actor.orgId))
    .orderBy(desc(attendanceLocationNotices.acceptedAt), desc(attendanceLocationNotices.createdAt))
    .limit(1);
  return {
    retentionDays: row?.retentionDays ?? null,
    version: LOCATION_NOTICE_VERSION,
    accepted:
      row !== undefined &&
      row.version === LOCATION_NOTICE_VERSION &&
      row.days === row.retentionDays,
  };
}

/** Which of the people have accepted the notice in force; one read for all of them. */
export async function acceptedAmong(
  s: ScopedSession,
  personIds: readonly string[],
  retentionDays: number,
): Promise<Set<string>> {
  if (personIds.length === 0) return new Set();
  const rows = await s.tx
    .selectDistinctOn([attendanceLocationNotices.personId], {
      personId: attendanceLocationNotices.personId,
      version: attendanceLocationNotices.textVersion,
      days: attendanceLocationNotices.retentionDays,
    })
    .from(attendanceLocationNotices)
    .where(
      and(
        eq(attendanceLocationNotices.orgId, s.actor.orgId),
        inArray(attendanceLocationNotices.personId, [...personIds]),
      ),
    )
    .orderBy(
      attendanceLocationNotices.personId,
      desc(attendanceLocationNotices.acceptedAt),
      desc(attendanceLocationNotices.createdAt),
    );
  return new Set(
    rows
      .filter((r) => r.version === LOCATION_NOTICE_VERSION && r.days === retentionDays)
      .map((r) => r.personId),
  );
}

/** Records that the person accepted the notice they were shown. Own acceptance only. */
export async function acceptLocationNotice(
  s: ScopedSession,
  input: { text: string; retentionDays: number },
  options: { now?: Date } = {},
): Promise<void> {
  if (!can(s, p['attendance.punch.self'])) throw new AccessDeniedError();
  if (input.text.trim().length < 10) throw new ValidationError('errors.attendance.badNotice');
  const { personId } = await ownPerson(s);
  const days = await retentionDaysOf(s);
  // The period changed while the screen was open: the person has to read the new one.
  if (days === null || days !== input.retentionDays)
    throw new ConflictError('errors.attendance.noticeChanged');
  await s.tx.insert(attendanceLocationNotices).values({
    orgId: s.actor.orgId,
    personId,
    textVersion: LOCATION_NOTICE_VERSION,
    retentionDays: days,
    textSha256: createHash('sha256').update(input.text).digest('hex'),
    acceptedAt: options.now ?? clockNow(),
  });
  await s.audit({
    action: 'attendance.location.notice.accept',
    entityType: AUDIT.locationNotice,
    entityId: personId,
    metadata: { textVersion: LOCATION_NOTICE_VERSION, retentionDays: days },
  });
}

/** How long positions are kept. Needs `attendance.location.view` or `attendance.location.manage`. */
export async function locationRetention(
  s: ScopedSession,
): Promise<{ retentionDays: number | null }> {
  if (!can(s, p['attendance.location.view']) && !can(s, p['attendance.location.manage']))
    throw new AccessDeniedError();
  return { retentionDays: await retentionDaysOf(s) };
}

/**
 * Sets how long positions are kept. A shorter period takes effect at the next sweep; everyone is
 * asked to accept the notice again before anything more is stored.
 */
export async function saveLocationRetention(
  s: ScopedSession,
  input: { retentionDays: number },
): Promise<void> {
  if (!can(s, p['attendance.location.manage'])) throw new AccessDeniedError();
  const days = input.retentionDays;
  if (!Number.isInteger(days) || days < 1 || days > MAX_LOCATION_RETENTION_DAYS)
    throw new ValidationError('errors.attendance.badRetention');
  const [existing] = await s.tx
    .select({ id: attendanceLocationSettings.id })
    .from(attendanceLocationSettings)
    .where(eq(attendanceLocationSettings.orgId, s.actor.orgId));
  if (existing) {
    await s.update(locationSettingsResource, existing.id, { retentionDays: days });
  } else {
    await s.create(locationSettingsResource, { retentionDays: days });
  }
}

/** Keeps where a punch or check-in was made. The caller has decided that it may be kept. */
export async function storePosition(
  s: ScopedSession,
  input: {
    personId: string;
    punchId?: string;
    checkInId?: string;
    workDate: string;
    siteId: string | null;
    position: DevicePosition;
    fence: Geofence | null;
    capturedAt: Date;
  },
): Promise<void> {
  const { lat, lng, accuracyM } = input.position;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(accuracyM)) return;
  await s.tx.insert(attendancePositions).values({
    orgId: s.actor.orgId,
    personId: input.personId,
    punchId: input.punchId ?? null,
    checkInId: input.checkInId ?? null,
    workDate: input.workDate,
    siteId: input.siteId,
    latitude: lat,
    longitude: lng,
    accuracyM: Math.round(accuracyM),
    fence: input.fence,
    capturedAt: input.capturedAt,
  });
}

/**
 * A field day: the person has punched on duty on it, or an approved correction marked it on duty.
 * Check-ins are recorded only on such a day.
 */
export async function isFieldDay(
  s: ScopedSession,
  personId: string,
  date: string,
  punches: readonly { kind: string }[],
): Promise<boolean> {
  if (punches.some((punch) => punch.kind === 'on_duty')) return true;
  const found = await s.tx
    .select({ one: sql<number>`1` })
    .from(attendanceDayMarkers)
    .where(
      and(
        eq(attendanceDayMarkers.orgId, s.actor.orgId),
        eq(attendanceDayMarkers.personId, personId),
        eq(attendanceDayMarkers.workDate, date),
        eq(attendanceDayMarkers.kind, 'on_duty'),
      ),
    )
    .limit(1);
  return found.length > 0;
}
