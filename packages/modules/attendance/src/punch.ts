import { randomUUID } from 'node:crypto';
import { and, asc, eq, gte, lt, sql } from '@solarhr/db/orm';
import {
  attendanceCheckIns,
  attendanceLocations,
  attendancePunches,
  locations,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  ConflictError,
  businessDate,
  distanceMeters,
  geofenceSchema,
  isWithinGeofence,
  type Geofence,
  type ScopedSession,
} from '@solarhr/core';
import {
  documentsResource,
  getDocumentTypeByKey,
  hasConsent,
  recordConsent,
  requestDownload,
  storeDocument,
} from '@solarhr/core/documents';
import { now as clockNow } from './clock';
import { AUDIT, SELFIE_DOCUMENT_TYPE, SELFIE_OWNER_TYPE, type PresenceKind } from './constants';
import { orgTimeZone, recomputeDays, trustedSession } from './compute';
import { addDays } from './engine';
import { attendancePermissions as p } from './permissions';
import { NO_CAPTURE, policyBook, readGradePolicy, type CapturePolicy } from './policy';
import { can, ownPerson, owningDay } from './person';
import { assertPeriodOpen } from './seams';
import {
  isFieldDay,
  keepsPosition,
  noticeState,
  storePosition,
  type DevicePosition,
} from './positions';
import { personCondition } from '@solarhr/module-people';

/*
 * Punching in and out (ATT-01). The server's time is the punch's time; the client's own clock is
 * kept beside it. A punch carries an idempotency key so a retried request returns the first punch
 * instead of making a second one. Punches are append-only (database guard): a correction is a new
 * punch from an approved regularisation. Optional selfie and location check are switched by the
 * policy for the person's grade. The punch keeps the check's result, the distance from the boundary
 * centre and the accuracy; where it was made is kept beside it (positions.ts) when the policy checks
 * location and the person has accepted the notice. Nothing about location or the photo is written to
 * audit text or notifications.
 */

export interface PunchRequest {
  /** Chosen by the client once per user action; a retry reuses it. */
  idempotencyKey: string;
  source: 'web' | 'phone';
  kind?: PresenceKind | undefined;
  /** The client's own clock, for comparison only. */
  clientTime?: string | null | undefined;
  /** The direction the person saw on screen; a mismatch is refused so a stale screen never flips a punch. */
  expect?: 'in' | 'out' | undefined;
  /** Position at the moment of the punch (only when the policy asks for it). */
  position?: DevicePosition | null | undefined;
  selfie?: { mediaType: string; base64: string } | null | undefined;
}

export interface PunchResult {
  punchId: string;
  direction: 'in' | 'out';
  at: string;
  kind: PresenceKind;
  locationStatus: string;
  /** True when this key had been used: the first punch is returned and nothing was added. */
  duplicate: boolean;
  workDate: string;
}

type PunchRow = typeof attendancePunches.$inferSelect;

const KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

function toResult(row: PunchRow, workDate: string, duplicate: boolean): PunchResult {
  return {
    punchId: row.id,
    direction: row.direction as 'in' | 'out',
    at: row.punchedAt.toISOString(),
    kind: row.kind as PresenceKind,
    locationStatus: row.locationStatus,
    duplicate,
    workDate,
  };
}

async function boundaryOf(s: ScopedSession, locationId: string | null): Promise<Geofence | null> {
  if (!locationId) return null;
  const [mine] = await s.tx
    .select()
    .from(attendanceLocations)
    .where(
      and(
        eq(attendanceLocations.orgId, s.actor.orgId),
        eq(attendanceLocations.locationId, locationId),
      ),
    );
  if (mine)
    return { type: 'circle', lat: mine.centreLat, lng: mine.centreLng, radiusM: mine.radiusM };
  // Falls back to the boundary kept on the core location record, read only.
  const [core] = await s.tx
    .select({ geofence: locations.geofence })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, locationId)));
  const parsed = geofenceSchema.safeParse(core?.geofence);
  return parsed.success ? parsed.data : null;
}

interface LocationOutcome {
  status: PunchRow['locationStatus'];
  distanceM: number | null;
  accuracyM: number | null;
  /** The boundary the position was judged against; null when nothing was judged. */
  fence: Geofence | null;
}

async function checkLocation(
  s: ScopedSession,
  capture: CapturePolicy,
  kind: PresenceKind,
  locationId: string | null,
  position: PunchRequest['position'],
): Promise<LocationOutcome> {
  if (capture.locationCheck === 'off' || kind !== 'office') {
    return { status: 'not_checked', distanceM: null, accuracyM: null, fence: null };
  }
  const fence = await boundaryOf(s, locationId);
  if (!fence) return { status: 'no_boundary', distanceM: null, accuracyM: null, fence: null };
  const usable = position && position.accuracyM <= capture.locationMaxAccuracyM;
  if (!usable) {
    if (capture.locationCheck === 'refuse')
      throw new ValidationError('errors.attendance.locationUnavailable');
    return {
      status: 'unavailable',
      distanceM: null,
      accuracyM: position ? Math.round(position.accuracyM) : null,
      fence: null,
    };
  }
  const inside = isWithinGeofence(fence, position);
  const distanceM = fence.type === 'circle' ? Math.round(distanceMeters(fence, position)) : null;
  if (!inside && capture.locationCheck === 'refuse') {
    throw new ValidationError('errors.attendance.outsideBoundary');
  }
  return {
    status: inside ? 'inside' : 'outside',
    distanceM,
    accuracyM: Math.round(position.accuracyM),
    fence,
  };
}

export interface NewPunch {
  id?: string;
  personId: string;
  /** The day the punch belongs to (the one whose window holds its time). */
  workDate: string;
  at: Date;
  clientTime: Date | null;
  direction: 'in' | 'out';
  kind: PresenceKind;
  source: 'web' | 'phone' | 'device';
  idempotencyKey: string;
  selfieDocumentId: string | null;
  location: {
    status: PunchRow['locationStatus'];
    distanceM: number | null;
    accuracyM: number | null;
  };
  createdBy: string | null;
}

/**
 * The one way a punch a person made is written, whether they pressed the button or a device's log
 * was imported: refused when the day's period is closed, then stored, then audited. Who may punch,
 * the direction, and the selfie and location rules are the caller's to decide; the day is
 * recomputed by the caller (an import does it once for all its days).
 */
export async function writePunch(
  s: ScopedSession,
  input: NewPunch,
  options: {
    /** Runs after the row is written and before it is audited. */
    beforeAudit?: (row: PunchRow) => Promise<void>;
    /** Whose audit entry it is, when the row is written by a system session for someone. */
    auditAs?: ScopedSession;
    /** Where an imported punch came from, added to the audit entry. */
    from?: Record<string, string | number>;
  } = {},
): Promise<PunchRow> {
  await assertPeriodOpen(s, { personId: input.personId, date: input.workDate });
  const [row] = await s.tx
    .insert(attendancePunches)
    .values({
      ...(input.id ? { id: input.id } : {}),
      orgId: s.actor.orgId,
      personId: input.personId,
      punchedAt: input.at,
      clientTime: input.clientTime,
      direction: input.direction,
      kind: input.kind,
      source: input.source,
      idempotencyKey: input.idempotencyKey,
      selfieDocumentId: input.selfieDocumentId,
      locationStatus: input.location.status,
      locationDistanceM: input.location.distanceM,
      locationAccuracyM: input.location.accuracyM,
      createdBy: input.createdBy,
    })
    .returning();
  await options.beforeAudit?.(row!);
  await (options.auditAs ?? s).audit({
    action: 'attendance.punch',
    entityType: AUDIT.punch,
    entityId: row!.id,
    after: { direction: input.direction, kind: input.kind, source: input.source },
    metadata: { workDate: input.workDate, personId: input.personId, ...options.from },
  });
  return row!;
}

/** The person's check-ins of one day, oldest first. */
export async function checkInsOn(s: ScopedSession, personId: string, date: string) {
  const rows = await s.tx
    .select()
    .from(attendanceCheckIns)
    .where(
      and(
        eq(attendanceCheckIns.orgId, s.actor.orgId),
        eq(attendanceCheckIns.personId, personId),
        eq(attendanceCheckIns.workDate, date),
      ),
    )
    .orderBy(asc(attendanceCheckIns.recordedAt), asc(attendanceCheckIns.id));
  return rows.map((row) => ({
    id: row.id,
    at: row.recordedAt.toISOString(),
    place: row.place,
    note: row.note,
    hasPhoto: row.photoDocumentId !== null,
  }));
}

/** Punches of the person inside one day window, oldest first. */
async function punchesIn(s: ScopedSession, personId: string, window: { from: string; to: string }) {
  return s.tx
    .select()
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.personId, personId),
        gte(attendancePunches.punchedAt, new Date(window.from)),
        lt(attendancePunches.punchedAt, new Date(window.to)),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt), asc(attendancePunches.id));
}

/**
 * Records a punch for the signed-in person. Server time decides; the day is the one whose window
 * contains the time (so the early hours after a night shift's midnight stay with the shift's day).
 */
export async function punch(
  s: ScopedSession,
  input: PunchRequest,
  options: { now?: Date } = {},
): Promise<PunchResult> {
  if (!can(s, p['attendance.punch.self'])) throw new AccessDeniedError();
  if (!KEY.test(input.idempotencyKey)) throw new ValidationError('errors.attendance.badKey');
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);

  // Two submits of one press take turns: the second finds the first punch and stores no second selfie.
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`attendance:punch:${s.actor.orgId}:${personId}:${input.idempotencyKey}`}))`,
  );
  const [seen] = await s.tx
    .select()
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.personId, personId),
        eq(attendancePunches.idempotencyKey, input.idempotencyKey),
      ),
    );
  if (seen) {
    const timeZone = await orgTimeZone(s);
    return toResult(seen, businessDate(timeZone, seen.punchedAt), true);
  }

  const day = await owningDay(s, personId, at);
  if (!day.seat) throw new ValidationError('errors.attendance.noEmployment');
  await assertPeriodOpen(s, { personId, date: day.date });

  const book = await policyBook(s);
  const policy = readGradePolicy(book, day.seat.gradeCode, day.date, day.seat.locationCode);
  const capture = policy?.capture ?? NO_CAPTURE;
  const existing = await punchesIn(s, personId, day.window);
  const last = existing.at(-1);
  const direction: 'in' | 'out' = last?.direction === 'in' ? 'out' : 'in';
  if (input.expect && input.expect !== direction)
    throw new ConflictError('errors.attendance.stateChanged');
  // A check-out is of the same kind as the check-in it closes.
  const kind: PresenceKind =
    direction === 'out' && last ? (last.kind as PresenceKind) : (input.kind ?? 'office');
  if (kind === 'wfh' && !capture.wfhPunch)
    throw new ValidationError('errors.attendance.kindNotAllowed');
  if (kind === 'on_duty' && !capture.onDutyPunch)
    throw new ValidationError('errors.attendance.kindNotAllowed');

  const location = await checkLocation(s, capture, kind, day.seat.locationId, input.position);

  const punchId = randomUUID();
  let selfieDocumentId: string | null = null;
  if (input.selfie) {
    if (capture.selfie === 'off') throw new ValidationError('errors.attendance.selfieNotAllowed');
    selfieDocumentId = await storeSelfie(s, {
      personId,
      punchId,
      mediaType: input.selfie.mediaType,
      base64: input.selfie.base64,
      retentionDays: capture.selfieRetentionDays,
      at,
      legalEntityId: day.seat.legalEntityId,
      departmentId: day.seat.departmentId,
      timeZone: day.timeZone,
    });
  } else if (capture.selfie === 'required') {
    throw new ValidationError('errors.attendance.selfieRequired');
  }

  const clientTime = input.clientTime ? new Date(input.clientTime) : null;
  const row = await writePunch(
    s,
    {
      id: punchId,
      personId,
      workDate: day.date,
      at,
      clientTime: clientTime && !Number.isNaN(clientTime.getTime()) ? clientTime : null,
      direction,
      kind,
      source: input.source,
      idempotencyKey: input.idempotencyKey,
      selfieDocumentId,
      location,
      createdBy: s.actor.userId,
    },
    {
      beforeAudit: async (written) => {
        if (
          input.position &&
          keepsPosition(capture, kind) &&
          (await noticeState(s, personId)).accepted
        ) {
          await storePosition(s, {
            personId,
            punchId: written.id,
            workDate: day.date,
            siteId: day.seat!.locationId,
            position: input.position,
            fence: location.fence,
            capturedAt: at,
          });
        }
      },
    },
  );
  await recomputeDays(s, { personIds: [personId], from: day.date, to: day.date, now: at });
  return toResult(row, day.date, false);
}

// ---------------------------------------------------------------------------------------------
// Selfie

async function storeSelfie(
  s: ScopedSession,
  input: {
    personId: string;
    punchId: string;
    mediaType: string;
    base64: string;
    retentionDays: number;
    at: Date;
    legalEntityId: string | null;
    departmentId: string;
    timeZone: string;
  },
): Promise<string> {
  const trusted = trustedSession(s);
  const type = await getDocumentTypeByKey(trusted, SELFIE_DOCUMENT_TYPE).catch(() => {
    throw new ValidationError('errors.attendance.selfieNotSetUp');
  });
  if (!(await hasConsent(trusted, input.personId, type))) {
    throw new ValidationError('errors.attendance.selfieConsentRequired');
  }
  const bytes = Buffer.from(input.base64, 'base64');
  const { document } = await storeDocument(trusted, {
    typeKey: SELFIE_DOCUMENT_TYPE,
    ownerEntityType: SELFIE_OWNER_TYPE,
    ownerEntityId: input.punchId,
    // The owner is set here, from the signed-in person: never from the client.
    subjectUserId: input.personId,
    legalEntityId: input.legalEntityId,
    departmentId: input.departmentId,
    title: 'Punch selfie',
    fileName: 'punch.jpg',
    mediaType: input.mediaType,
    bytes,
  });
  // Retention comes from the policy for the person's grade, not from the document type.
  const until = addDays(businessDate(input.timeZone, input.at), input.retentionDays);
  await trusted.update(documentsResource, document.id, { retentionUntil: until });
  return document.id;
}

/** Records the person's consent to punch selfies (the text they were shown). Own consent only. */
export async function recordSelfieConsent(
  s: ScopedSession,
  text: string,
): Promise<{ textVersion: string }> {
  if (!can(s, p['attendance.punch.self'])) throw new AccessDeniedError();
  const { personId } = await ownPerson(s);
  const row = await recordConsent(trustedSession(s), {
    subjectUserId: personId,
    typeKey: SELFIE_DOCUMENT_TYPE,
    text,
  });
  await s.audit({
    action: 'attendance.selfie.consent',
    entityType: AUDIT.selfie,
    entityId: personId,
    metadata: { textVersion: row.textVersion },
  });
  return { textVersion: row.textVersion };
}

/**
 * A short-lived link to a punch selfie. Needs `attendance.selfie.view` for the person in scope;
 * every view is audited with who looked and which punch.
 */
export async function viewSelfie(
  s: ScopedSession,
  punchId: string,
): Promise<{ url: string; expiresInSeconds: number }> {
  if (!can(s, p['attendance.selfie.view'])) throw new AccessDeniedError();
  const [row] = await s.tx
    .select({
      personId: attendancePunches.personId,
      documentId: attendancePunches.selfieDocumentId,
    })
    .from(attendancePunches)
    .where(and(eq(attendancePunches.orgId, s.actor.orgId), eq(attendancePunches.id, punchId)));
  if (!row?.documentId) throw new NotFoundError();
  const visible = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, row.personId), await personCondition(s, p['attendance.selfie.view'])));
  if (visible.length === 0) throw new NotFoundError();
  // The audit row comes first: a failed download is still a recorded attempt.
  await s.audit({
    action: 'attendance.selfie.view',
    entityType: AUDIT.selfie,
    entityId: punchId,
    metadata: { personId: row.personId },
  });
  const download = await requestDownload(trustedSession(s), row.documentId);
  return { url: download.url, expiresInSeconds: download.expiresInSeconds };
}

// ---------------------------------------------------------------------------------------------
// The state the punch screen needs

export interface PunchStatus {
  personId: string;
  date: string;
  /** What the next punch would be. */
  next: 'in' | 'out';
  punches: {
    id: string;
    direction: 'in' | 'out';
    at: string;
    kind: string;
    source: string;
    locationStatus: string;
    hasSelfie: boolean;
  }[];
  capture: {
    selfie: CapturePolicy['selfie'];
    location: CapturePolicy['locationCheck'];
    wfh: boolean;
    onDuty: boolean;
    /** A boundary exists for the person's work location. */
    boundary: boolean;
    consent: boolean;
    /**
     * The location notice; null when the policy does not check location. `retentionDays` null
     * means the company has set no period, so no position is stored.
     */
    notice: { retentionDays: number | null; accepted: boolean } | null;
  };
  /** A field day (on duty): check-ins are recorded on it. */
  fieldDay: boolean;
  /** Today's own check-ins, oldest first. */
  checkIns: {
    id: string;
    at: string;
    place: string | null;
    note: string | null;
    hasPhoto: boolean;
  }[];
  shift: { code: string; start: string; end: string } | null;
}

export async function punchStatus(
  s: ScopedSession,
  /** `checkIns: false` for a screen that shows none (the home card): they are not read. */
  options: { now?: Date; checkIns?: boolean } = {},
): Promise<PunchStatus> {
  if (!can(s, p['attendance.punch.self'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  const day = await owningDay(s, personId, at);
  const rows = await punchesIn(s, personId, day.window);
  const book = await policyBook(s);
  const policy = day.seat
    ? readGradePolicy(book, day.seat.gradeCode, day.date, day.seat.locationCode)
    : null;
  const capture = policy?.capture ?? NO_CAPTURE;
  const trusted = trustedSession(s);
  let consent = true;
  if (capture.selfie !== 'off') {
    consent = await getDocumentTypeByKey(trusted, SELFIE_DOCUMENT_TYPE)
      .then((type) => hasConsent(trusted, personId, type))
      .catch(() => false);
  }
  const notice = capture.locationCheck === 'off' ? null : await noticeState(s, personId);
  const fieldDay = options.checkIns !== false && (await isFieldDay(s, personId, day.date, rows));
  const checkIns = fieldDay ? await checkInsOn(s, personId, day.date) : [];
  return {
    personId,
    date: day.date,
    next: rows.at(-1)?.direction === 'in' ? 'out' : 'in',
    punches: rows.map((r) => ({
      id: r.id,
      direction: r.direction as 'in' | 'out',
      at: r.punchedAt.toISOString(),
      kind: r.kind,
      source: r.source,
      locationStatus: r.locationStatus,
      hasSelfie: r.selfieDocumentId !== null,
    })),
    capture: {
      selfie: capture.selfie,
      location: capture.locationCheck,
      wfh: capture.wfhPunch,
      onDuty: capture.onDutyPunch,
      boundary:
        capture.locationCheck !== 'off' &&
        (await boundaryOf(s, day.seat?.locationId ?? null)) !== null,
      consent,
      notice: notice && { retentionDays: notice.retentionDays, accepted: notice.accepted },
    },
    fieldDay,
    checkIns,
    shift: day.roster.shift
      ? { code: day.roster.shift.code, start: day.roster.shift.start, end: day.roster.shift.end }
      : null,
  };
}
