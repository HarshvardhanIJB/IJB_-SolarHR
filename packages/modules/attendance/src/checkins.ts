import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, gte, lt, sql } from '@solarhr/db/orm';
import { attendanceCheckIns, attendancePunches, documentVersions } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { getDocumentTypeByKey, storeDocument } from '@solarhr/core/documents';
import { now as clockNow } from './clock';
import {
  AUDIT,
  CHECK_IN_NOTE_MAX,
  CHECK_IN_OWNER_TYPE,
  CHECK_IN_PHOTO_DOCUMENT_TYPE,
  CHECK_IN_PLACE_MAX,
} from './constants';
import { trustedSession } from './compute';
import { attendancePermissions as p } from './permissions';
import { NO_CAPTURE, policyBook, readGradePolicy } from './policy';
import { can, ownPerson, owningDay } from './person';
import { stripJpegMetadata } from './pure/jpeg';
import {
  isFieldDay,
  keepsPosition,
  noticeState,
  storePosition,
  type DevicePosition,
} from './positions';

/*
 * Field check-ins: during a field day a person records where they are, with a place name or a note,
 * the time and, if the policy checks location and they have accepted the notice, the position. A
 * check-in is a record the person makes; nothing is read between check-ins, and no day, status or
 * pay figure depends on one.
 */

export interface CheckInRequest {
  /** Chosen by the client once per user action; a retry reuses it. */
  idempotencyKey: string;
  place?: string | null | undefined;
  note?: string | null | undefined;
  position?: DevicePosition | null | undefined;
  /** A JPEG. Its metadata is removed before it is kept. */
  photo?: { base64: string } | null | undefined;
}

export interface CheckInResult {
  checkInId: string;
  at: string;
  workDate: string;
  /** True when this key had been used: nothing was added. */
  duplicate: boolean;
}

const KEY = /^[A-Za-z0-9_.:-]{8,128}$/;

async function byKey(s: ScopedSession, personId: string, key: string) {
  const [row] = await s.tx
    .select()
    .from(attendanceCheckIns)
    .where(
      and(
        eq(attendanceCheckIns.orgId, s.actor.orgId),
        eq(attendanceCheckIns.personId, personId),
        eq(attendanceCheckIns.idempotencyKey, key),
      ),
    );
  return row ?? null;
}

const said = (value: string | null | undefined, max: number): string | null => {
  const text = value?.trim() ?? '';
  if (text.length > max) throw new ValidationError('errors.attendance.checkInTooLong');
  return text === '' ? null : text;
};

/** True when the sent photo is the stored one (both without metadata), or neither has one. */
async function samePhoto(
  s: ScopedSession,
  documentId: string | null,
  photo: CheckInRequest['photo'],
): Promise<boolean> {
  if (!documentId || !photo) return !documentId && !photo;
  const bytes = stripJpegMetadata(Buffer.from(photo.base64, 'base64'));
  if (!bytes) return false;
  const [stored] = await s.tx
    .select({ sha256: documentVersions.sha256 })
    .from(documentVersions)
    .where(
      and(eq(documentVersions.orgId, s.actor.orgId), eq(documentVersions.documentId, documentId)),
    );
  return stored?.sha256 === createHash('sha256').update(bytes).digest('hex');
}

/** Records a check-in for the signed-in person, at the server's time. */
export async function recordCheckIn(
  s: ScopedSession,
  input: CheckInRequest,
  options: { now?: Date } = {},
): Promise<CheckInResult> {
  if (!can(s, p['attendance.punch.self'])) throw new AccessDeniedError();
  if (!KEY.test(input.idempotencyKey)) throw new ValidationError('errors.attendance.badKey');
  const place = said(input.place, CHECK_IN_PLACE_MAX);
  const note = said(input.note, CHECK_IN_NOTE_MAX);
  if (!place && !note) throw new ValidationError('errors.attendance.checkInEmpty');
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);

  // Two submits of one press take turns, so the second sees the first and stores no second photo.
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`attendance:check-in:${s.actor.orgId}:${personId}:${input.idempotencyKey}`}))`,
  );
  const seen = await byKey(s, personId, input.idempotencyKey);
  if (seen) {
    // A retry that was edited is not the check-in that was saved: say so rather than drop the edit.
    if (
      seen.place !== place ||
      seen.note !== note ||
      !(await samePhoto(s, seen.photoDocumentId, input.photo))
    )
      throw new ConflictError('errors.attendance.checkInChanged');
    return {
      checkInId: seen.id,
      at: seen.recordedAt.toISOString(),
      workDate: seen.workDate,
      duplicate: true,
    };
  }

  const day = await owningDay(s, personId, at);
  if (!day.seat) throw new ValidationError('errors.attendance.noEmployment');
  const punches = await s.tx
    .select({ kind: attendancePunches.kind })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.personId, personId),
        gte(attendancePunches.punchedAt, new Date(day.window.from)),
        lt(attendancePunches.punchedAt, new Date(day.window.to)),
      ),
    )
    .orderBy(asc(attendancePunches.punchedAt));
  if (!(await isFieldDay(s, personId, day.date, punches)))
    throw new ValidationError('errors.attendance.notFieldDay');

  const policy = readGradePolicy(
    await policyBook(s),
    day.seat.gradeCode,
    day.date,
    day.seat.locationCode,
  );
  const capture = policy?.capture ?? NO_CAPTURE;
  const notice = await noticeState(s, personId);

  const checkInId = randomUUID();
  let photoDocumentId: string | null = null;
  if (input.photo) {
    photoDocumentId = await storePhoto(s, {
      personId,
      checkInId,
      base64: input.photo.base64,
      retentionDays: notice.retentionDays,
      legalEntityId: day.seat.legalEntityId,
      departmentId: day.seat.departmentId,
    });
  }

  const [row] = await s.tx
    .insert(attendanceCheckIns)
    .values({
      id: checkInId,
      orgId: s.actor.orgId,
      personId,
      workDate: day.date,
      recordedAt: at,
      place,
      note,
      photoDocumentId,
      siteId: day.seat.locationId,
      idempotencyKey: input.idempotencyKey,
      createdBy: s.actor.userId,
    })
    .returning();
  if (input.position && notice.accepted && keepsPosition(capture, 'on_duty')) {
    await storePosition(s, {
      personId,
      checkInId: row!.id,
      workDate: day.date,
      siteId: day.seat.locationId,
      position: input.position,
      // A check-in is not judged against any boundary.
      fence: null,
      capturedAt: at,
    });
  }
  await s.audit({
    action: 'attendance.check_in',
    entityType: AUDIT.checkIn,
    entityId: row!.id,
    metadata: { workDate: day.date, personId, photo: photoDocumentId !== null },
  });
  return { checkInId: row!.id, at: at.toISOString(), workDate: day.date, duplicate: false };
}

async function storePhoto(
  s: ScopedSession,
  input: {
    personId: string;
    checkInId: string;
    base64: string;
    retentionDays: number | null;
    legalEntityId: string | null;
    departmentId: string;
  },
): Promise<string> {
  const trusted = trustedSession(s);
  // Without a retention period a photo would be kept for ever.
  if (input.retentionDays === null) throw new ValidationError('errors.attendance.photoNotSetUp');
  await getDocumentTypeByKey(trusted, CHECK_IN_PHOTO_DOCUMENT_TYPE).catch(() => {
    throw new ValidationError('errors.attendance.photoNotSetUp');
  });
  const bytes = stripJpegMetadata(Buffer.from(input.base64, 'base64'));
  if (!bytes) throw new ValidationError('errors.attendance.badPhoto');
  const { document } = await storeDocument(trusted, {
    typeKey: CHECK_IN_PHOTO_DOCUMENT_TYPE,
    ownerEntityType: CHECK_IN_OWNER_TYPE,
    ownerEntityId: input.checkInId,
    // The owner is set here, from the signed-in person: never from the client.
    subjectUserId: input.personId,
    legalEntityId: input.legalEntityId,
    departmentId: input.departmentId,
    title: 'Check-in photo',
    fileName: 'check-in.jpg',
    mediaType: 'image/jpeg',
    bytes: Buffer.from(bytes),
  });
  // No retention date of its own: the location sweep is the one clock, so the photo follows the
  // company's period even when that changes, and core never marks it due on a different day.
  return document.id;
}
