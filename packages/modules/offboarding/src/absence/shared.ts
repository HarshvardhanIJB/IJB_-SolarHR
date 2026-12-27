import { and, asc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  absenceCases,
  absenceEvents,
  absenceNotices,
  absenceReplies,
  approvalRequests,
  attendancePunches,
  leaveRequests,
  orgs,
  people,
  type AbsenceCaseRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  defineResource,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import { storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { dailyRecords, isAttended } from '@solarhr/module-attendance';
import { lossOfPay, unrecordedDays } from '@solarhr/module-leave';
import { attendedNotice } from '@solarhr/module-settlements';
import { ABSENCE_AUDIT, ABSENCE_DOCUMENT_TYPE } from '../constants';
import { can, delegated, trustedSession, unsealJson } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { addDays } from '../pure/dates';
import type { SpellDay } from '../pure/absence';

/* What the absence services share: the resource and its scope, the trail, the documents and facts. */

export const absenceResource = defineResource({
  type: ABSENCE_AUDIT,
  table: absenceCases,
  permissions: {
    read: p['offboarding.absence.read'],
    create: p['offboarding.absence.open'],
    update: p['offboarding.absence.notice'],
    delete: p['offboarding.absence.open'],
  },
  scope: {
    entity: absenceCases.legalEntityId,
    department: absenceCases.departmentId,
    subject: absenceCases.personId,
  },
});

/** The person record's own document owner (`people.person`, the person's file). */
const PERSON_OWNER = 'people.person';

/** A case by id as trusted code (the caller checks who may see it). */
export async function absenceRow(
  s: ScopedSession,
  caseId: string,
  options: { lock?: boolean } = {},
): Promise<AbsenceCaseRow> {
  const q = trustedSession(s)
    .tx.select()
    .from(absenceCases)
    .where(and(eq(absenceCases.orgId, s.actor.orgId), eq(absenceCases.id, caseId)));
  const [row] = options.lock ? await q.for('update') : await q;
  if (!row) throw new NotFoundError();
  return row;
}

/**
 * The case, locked, for someone acting on it under `permission`: without the right at all it is
 * said; out of the right's scope the case is not there; nobody acts on a case about themself.
 */
export async function actOn(
  s: ScopedSession,
  caseId: string,
  permission: string,
): Promise<AbsenceCaseRow> {
  if (!can(s, permission)) throw new AccessDeniedError();
  const row = await absenceRow(s, caseId, { lock: true });
  const ok = await s.allows(absenceResource, permission, {
    orgId: s.actor.orgId,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    personId: row.personId,
  });
  if (!ok) throw new NotFoundError();
  if ((await personLogin(s, row.personId)) === s.actor.userId)
    throw new ConflictError('errors.offboarding.ownAbsence');
  return row;
}

export async function personLogin(s: ScopedSession, personId: string): Promise<string | null> {
  const [row] = await trustedSession(s)
    .tx.select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  return row?.userId ?? null;
}

export async function updateAbsence(
  s: ScopedSession,
  row: Pick<AbsenceCaseRow, 'id'>,
  patch: Partial<typeof absenceCases.$inferInsert>,
): Promise<AbsenceCaseRow> {
  const [out] = await trustedSession(s)
    .tx.update(absenceCases)
    .set({ ...patch, updatedBy: s.actor.userId })
    .where(and(eq(absenceCases.orgId, s.actor.orgId), eq(absenceCases.id, row.id)))
    .returning();
  return out!;
}

/** One entry of the case's trail (append-only). */
export async function absenceEvent(
  s: ScopedSession,
  row: Pick<AbsenceCaseRow, 'id' | 'personId'>,
  action: string,
  extra: { comment?: string | null; documentId?: string | null } = {},
): Promise<void> {
  await trustedSession(s)
    .tx.insert(absenceEvents)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      action,
      actorId: s.actor.userId,
      comment: extra.comment ?? null,
      documentId: extra.documentId ?? null,
    });
}

/**
 * Files a record the system made (a reply typed on screen, a decision) in the person's file. With
 * `forPerson` they see it among their own documents; without, only HR does.
 */
export async function fileRecord(
  s: ScopedSession,
  row: AbsenceCaseRow,
  input: { title: string; fileName: string; text: string; forPerson: boolean },
  deps: DocumentDeps = {},
): Promise<{ documentId: string; versionId: string }> {
  const { document, version } = await storeDocument(
    trustedSession(s),
    {
      typeKey: ABSENCE_DOCUMENT_TYPE,
      ownerEntityType: PERSON_OWNER,
      ownerEntityId: row.personId,
      subjectUserId: input.forPerson ? await personLogin(s, row.personId) : null,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
      title: input.title,
      fileName: input.fileName,
      mediaType: 'text/plain',
      bytes: new TextEncoder().encode(input.text),
    },
    deps,
  );
  return { documentId: document.id, versionId: version.id };
}

/** Where an uploaded file of a case belongs: the person's file, seen by them or by HR alone. */
export async function uploadTarget(
  s: ScopedSession,
  row: AbsenceCaseRow,
  input: { title: string; fileName: string; forPerson: boolean },
) {
  return {
    typeKey: ABSENCE_DOCUMENT_TYPE,
    ownerEntityType: PERSON_OWNER,
    ownerEntityId: row.personId,
    subjectUserId: input.forPerson ? await personLogin(s, row.personId) : null,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    title: input.title,
    fileName: input.fileName,
  };
}

/** The caller's session with the upload right only, so the file says who put it there. */
export const uploader = (s: ScopedSession): ScopedSession =>
  delegated(s, ['documents.document.upload', 'documents.document.read']);

/** How far back attendance is read for a run of absences. */
export const LOOKBACK_DAYS = 120;

/**
 * Refused when the person has been seen since the absence began: a day attended, a punch, or
 * approved leave. Their services are not ended for abandonment then, whatever the notices say.
 */
export async function requireStillAway(
  s: ScopedSession,
  personId: string,
  absentFrom: string,
  today: string,
): Promise<void> {
  const t = trustedSession(s);
  // Not seen is not the same as nothing on record.
  await requireKnownDays(s, personId, absentFrom, addDays(today, -1));
  const records = await dailyRecords(t, {
    personIds: [personId],
    from: absentFrom < addDays(today, -365) ? addDays(today, -365) : absentFrom,
    to: today,
  });
  if (records.some((r) => isAttended(r.status)))
    throw new ConflictError('errors.offboarding.cameBack');
  const [org] = await t.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  // A punch whose day has not been worked out yet counts too.
  const punches = await t.tx
    .select({ at: attendancePunches.punchedAt })
    .from(attendancePunches)
    .where(
      and(
        eq(attendancePunches.orgId, s.actor.orgId),
        eq(attendancePunches.personId, personId),
        gte(attendancePunches.punchedAt, new Date(`${addDays(absentFrom, -1)}T00:00:00Z`)),
      ),
    );
  if (punches.some((x) => businessDate(org?.timezone ?? 'Asia/Kolkata', x.at) >= absentFrom))
    throw new ConflictError('errors.offboarding.cameBack');
  const leave = await leaveAsked(s, personId, absentFrom, '9999-12-31');
  if (leave.some((l) => l.status === 'approved'))
    throw new ConflictError('errors.offboarding.leaveSince');
}

/** The leave a person asked for in a range, decided or waiting (both are contact). */
export async function leaveAsked(
  s: ScopedSession,
  personId: string,
  from: string,
  to: string,
): Promise<{ from: string; to: string; status: string }[]> {
  return trustedSession(s)
    .tx.select({
      from: leaveRequests.fromDate,
      to: leaveRequests.toDate,
      status: leaveRequests.status,
    })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, s.actor.orgId),
        eq(leaveRequests.personId, personId),
        inArray(leaveRequests.status, ['pending', 'approved', 'sent_back']),
        gte(leaveRequests.toDate, from),
        lte(leaveRequests.fromDate, to),
      ),
    )
    .orderBy(asc(leaveRequests.fromDate));
}

/** The person's days up to yesterday, as the spell rule reads them. */
export async function spellDays(
  s: ScopedSession,
  personId: string,
  today: string,
): Promise<SpellDay[]> {
  const from = addDays(today, -LOOKBACK_DAYS);
  const to = addDays(today, -1);
  const records = await dailyRecords(trustedSession(s), { personIds: [personId], from, to });
  const asked = await leaveAsked(s, personId, from, to);
  const unknown = new Set(await unrecordedDays(trustedSession(s), personId, from, to));
  const byDate = new Map(records.map((r) => [r.workDate, r.status]));
  const days: SpellDay[] = [];
  // Every date, so that a gap in the records is seen and never closed up.
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const status = byDate.get(date);
    const leave = asked.some((l) => l.from <= date && l.to >= date);
    const mark = unknown.has(date)
      ? ('unknown' as const)
      : leave
        ? ('other' as const)
        : status === 'absent'
          ? ('absent' as const)
          : status === undefined || status === 'weekly_off' || status === 'holiday'
            ? ('off' as const)
            : ('other' as const);
    days.push({ date, mark, attended: !!status && isAttended(status) });
  }
  return days;
}

/** A refusal that carries the days nothing is on record for, so the screen refusing can say them. */
export class UnknownDaysError extends ConflictError {
  constructor(
    code: string,
    readonly unknownDays: readonly string[],
  ) {
    super(code);
  }
}

/**
 * Refused while a passed working day of the range has no attendance record: nothing is decided on a
 * guess about whether they came. The refusal names the days.
 */
export async function requireKnownDays(
  s: ScopedSession,
  personId: string,
  from: string,
  to: string,
): Promise<void> {
  const days = await unrecordedDays(trustedSession(s), personId, from, to);
  if (days.length > 0) throw new UnknownDaysError('errors.offboarding.daysUnknown', days);
}

/** The notice counted as served so far, where every passed day of the period says something. */
export async function countedServed(
  s: ScopedSession,
  input: { personId: string; from: string; to: string },
): Promise<number> {
  const counted = await attendedNotice(s, input);
  if (counted.unknown.length > 0)
    throw new UnknownDaysError('errors.offboarding.daysUnknown', counted.unknown);
  return counted.served;
}

export type DayState = 'loss_of_pay' | 'leave' | 'leave_pending' | 'undecided' | 'unknown';

/**
 * The absent days of a range and what has been decided about each: loss of pay recorded, approved
 * leave, leave still waiting, or nothing yet. A working day with no record is listed as unknown.
 */
export async function absentDays(
  s: ScopedSession,
  personId: string,
  from: string,
  to: string,
): Promise<{ date: string; state: DayState }[]> {
  if (to < from) return [];
  const t = trustedSession(s);
  const records = await dailyRecords(t, { personIds: [personId], from, to });
  const absent = records.filter((r) => r.status === 'absent').map((r) => r.workDate);
  const unknown = (await unrecordedDays(t, personId, from, to)).map((date) => ({
    date,
    state: 'unknown' as const,
  }));
  if (absent.length === 0) return unknown;
  const asked = await leaveAsked(s, personId, from, to);
  const register = await lossOfPay(t, { from, to, personIds: [personId] });
  const lost = new Map<string, number>();
  for (const d of register.days) lost.set(d.workDate, (lost.get(d.workDate) ?? 0) + d.milliDays);
  for (const r of register.reversalsOfDays)
    lost.set(r.originalWorkDate, (lost.get(r.originalWorkDate) ?? 0) - r.milliDays);
  const decided = absent.map((date) => {
    const leave = asked.find((l) => l.from <= date && l.to >= date);
    // Unpaid leave records loss of pay too: the leave is what was decided.
    const state: DayState =
      leave?.status === 'approved'
        ? 'leave'
        : leave
          ? 'leave_pending'
          : (lost.get(date) ?? 0) >= 1000
            ? 'loss_of_pay'
            : 'undecided';
    return { date, state };
  });
  return [...decided, ...unknown].sort((a, b) => a.date.localeCompare(b.date));
}

/** Notices of a case in step order. */
export async function noticesOf(s: ScopedSession, caseId: string) {
  return trustedSession(s)
    .tx.select()
    .from(absenceNotices)
    .where(and(eq(absenceNotices.orgId, s.actor.orgId), eq(absenceNotices.caseId, caseId)))
    .orderBy(asc(absenceNotices.step));
}

export async function repliesOf(s: ScopedSession, caseId: string) {
  return trustedSession(s)
    .tx.select()
    .from(absenceReplies)
    .where(and(eq(absenceReplies.orgId, s.actor.orgId), eq(absenceReplies.caseId, caseId)))
    .orderBy(asc(absenceReplies.createdAt));
}

export async function isSentBack(s: ScopedSession, requestId: string): Promise<boolean> {
  const [request] = await trustedSession(s)
    .tx.select({ status: approvalRequests.status })
    .from(approvalRequests)
    .where(and(eq(approvalRequests.orgId, s.actor.orgId), eq(approvalRequests.id, requestId)));
  return request?.status === 'sent_back';
}

/**
 * One sealed value opened on its own: one that cannot be is said as such (and logged), and never
 * blanks the rest of the case.
 */
export async function opened(
  s: ScopedSession,
  seal: string,
  value: string,
  id: string,
): Promise<string | null> {
  try {
    return await unsealJson<string>(s, seal, value);
  } catch (error) {
    console.warn(`[offboarding] sealed value of ${id} not opened: ${(error as Error).name}`);
    return null;
  }
}
