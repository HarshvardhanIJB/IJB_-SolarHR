import { z } from 'zod';
import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  absenceCases,
  absenceDeliveries,
  absenceDispatches,
  absenceNotices,
  absenceReplies,
  legalEntities,
  people,
  ABSENCE_CHANNELS,
  ABSENCE_DELIVERY_OUTCOMES,
  ABSENCE_REPLY_WAYS,
  type AbsenceCaseRow,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  type ScopedSession,
  systemActor,
  ValidationError,
  withScope,
} from '@solarhr/core';
import { completeUpload, requestUpload, type DocumentDeps } from '@solarhr/core/documents';
import {
  generateDocument,
  getPublishedVersion,
  parseFields,
  type MergeData,
  type PdfRenderer,
} from '@solarhr/core/templates';
import {
  ABSENCE_ADDRESS_SEAL,
  ABSENCE_AUDIT,
  ABSENCE_DOCUMENT_TYPE,
  ABSENCE_NOTICE_TEMPLATE_KEYS,
  ABSENCE_REPLY_SEAL,
} from '../constants';
import { can, myPersonId, orgToday, requireUser, sealJson, trustedSession } from '../context';
import { jobWords, longDate } from '../letters';
import { absenceNotify, notifyQuietly } from '../notify';
import { offboardingPermissions as p } from '../permissions';
import {
  countsAsNotice,
  noticeHeading,
  noticeProgress,
  replyDueOn,
  type NoticeTemplate,
} from '../pure/absence';
import { isIsoDate } from '../pure/dates';
import {
  absenceEvent,
  absenceRow,
  actOn,
  fileRecord,
  noticesOf,
  personLogin,
  uploader,
  uploadTarget,
} from './shared';

/*
 * Notices and replies. HR prepares the next notice when the policy allows it, the worker makes the
 * letter from the company's template, and HR records how it was sent. Only registered post (with
 * the tracking number and a scan of the receipt) and delivery by hand (with a witness) count and
 * start the time to reply; the product's own e-mail is only queued, is shown as not delivered and
 * counts for nothing.
 */

const date = z.string().refine(isIsoDate);

function stillOpen(row: AbsenceCaseRow): void {
  if (row.stage !== 'open') throw new ConflictError('errors.offboarding.absenceNotOpen');
}

/** A reply can still arrive while an outcome waits for its approval. */
function notClosed(row: AbsenceCaseRow): void {
  if (row.stage !== 'open' && row.stage !== 'deciding')
    throw new ConflictError('errors.offboarding.absenceNotOpen');
}

export async function prepareNotice(
  s: ScopedSession,
  input: { caseId: string },
): Promise<{ id: string; step: number }> {
  const userId = requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.notice']);
  stillOpen(row);
  const today = await orgToday(s.tx, s.actor.orgId);
  const progress = noticeProgress(row.noticePlan, await noticesOf(s, row.id), today);
  if (!progress.canPrepare || !progress.next)
    throw new ConflictError(
      progress.waitUntil
        ? 'errors.offboarding.replyTimeRunning'
        : 'errors.offboarding.noticeWaiting',
    );
  const [notice] = await trustedSession(s)
    .tx.insert(absenceNotices)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      step: progress.next.step,
      template: progress.next.template,
      createdBy: userId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    })
    .returning();
  await absenceEvent(s, row, 'notice_prepared', { comment: String(progress.next.step) });
  await s.audit({
    action: 'offboarding.absence.notice_prepared',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { step: progress.next.step, template: progress.next.template },
  });
  return { id: notice!.id, step: notice!.step };
}

export interface NoticeDeps extends DocumentDeps {
  renderer: PdfRenderer;
}

/** A notice whose letter could not be made is put back for the worker, once what stopped it is put right. */
export async function retryNotice(s: ScopedSession, input: { noticeId: string }): Promise<void> {
  requireUser(s);
  const [found] = await trustedSession(s)
    .tx.select({ caseId: absenceNotices.caseId })
    .from(absenceNotices)
    .where(and(eq(absenceNotices.orgId, s.actor.orgId), eq(absenceNotices.id, input.noticeId)));
  if (!found) throw new NotFoundError();
  const row = await actOn(s, found.caseId, p['offboarding.absence.notice']);
  stillOpen(row);
  const [again] = await trustedSession(s)
    .tx.update(absenceNotices)
    .set({ status: 'preparing', failureReason: null, updatedAt: new Date() })
    .where(and(eq(absenceNotices.id, input.noticeId), eq(absenceNotices.status, 'failed')))
    .returning({ step: absenceNotices.step });
  if (!again) throw new ConflictError('errors.offboarding.noticeNotFailed');
  await s.audit({
    action: 'offboarding.absence.notice_retried',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { step: again.step },
  });
}

/** The worker: makes the letters of notices waiting for one, from the published templates. */
export async function runAbsenceNotices(
  db: Database,
  deps: NoticeDeps,
): Promise<{ ready: number; failed: number }> {
  const result = { ready: 0, failed: 0 };
  // Only those still preparing: one that failed leaves the queue, so it can never starve the rest.
  const pending = await db
    .select({ id: absenceNotices.id, orgId: absenceNotices.orgId, caseId: absenceNotices.caseId })
    .from(absenceNotices)
    .where(eq(absenceNotices.status, 'preparing'))
    .orderBy(asc(absenceNotices.updatedAt))
    .limit(50);
  for (const { id, orgId, caseId } of pending) {
    try {
      const outcome = await withScope(db, systemActor(orgId), async (s) => {
        const [notice] = await s.tx
          .select()
          .from(absenceNotices)
          .where(eq(absenceNotices.id, id))
          .for('update', { skipLocked: true });
        if (!notice || notice.documentId) return 'skipped' as const;
        const key = ABSENCE_NOTICE_TEMPLATE_KEYS[notice.template as NoticeTemplate];
        const published = await getPublishedVersion(s, key);
        const row = await absenceRow(s, notice.caseId);
        const [person] = await s.tx.select().from(people).where(eq(people.id, notice.personId));
        if (!person) throw new NotFoundError();
        const today = await orgToday(s.tx, orgId, (deps.now ?? (() => new Date()))());
        const job = await jobWords(s, row.employmentId, row.lastAttendedOn);
        const step = row.noticePlan.find((x) => x.step === notice.step)!;
        const data: MergeData = {
          employeeName: person.fullName,
          employeeCode: job.employeeCode ?? '—',
          designation: job.designation,
          department: job.department,
          lastAttendedOn: longDate(row.lastAttendedOn),
          absentFrom: longDate(row.absentFrom),
          noticeNumber: String(notice.step),
          noticeHeading: noticeHeading(row.noticePlan.length),
          replyDays: String(step.replyDays),
          earlierNotices: await earlierWords(s, row.id, notice.step),
        };
        const known = new Set(parseFields(published.version.fields).map((f) => f.key));
        for (const field of Object.keys(data)) if (!known.has(field)) delete data[field];
        const legalEntityId =
          row.legalEntityId ??
          (
            await s.tx
              .select({ id: legalEntities.id })
              .from(legalEntities)
              .where(eq(legalEntities.orgId, orgId))
              .orderBy(legalEntities.code)
              .limit(1)
          )[0]!.id;
        const generated = await generateDocument(
          s,
          {
            templateKey: key,
            data,
            legalEntityId,
            departmentId: row.departmentId,
            ownerEntityType: 'people.person',
            ownerEntityId: row.personId,
            // In the person's file for HR; the person reads it once it is sent (`absenceDocumentLink`).
            subjectUserId: null,
            title: `Absence notice ${notice.step}`,
            documentTypeKey: ABSENCE_DOCUMENT_TYPE,
            issueDate: today,
          },
          deps,
        );
        await s.tx
          .update(absenceNotices)
          .set({
            status: 'ready',
            documentId: generated.documentId,
            versionId: generated.versionId,
            madeOn: today,
          })
          .where(eq(absenceNotices.id, id));
        return 'ready' as const;
      });
      if (outcome === 'ready') result.ready += 1;
    } catch (error) {
      result.failed += 1;
      // The code or the kind of error, never its message: that may carry what was being written.
      const reason = (error as { code?: string }).code ?? (error as Error).name;
      console.warn(`[offboarding] absence notice ${id} of case ${caseId} failed: ${reason}`);
      await withScope(db, systemActor(orgId), async (s) => {
        await s.tx
          .update(absenceNotices)
          .set({ status: 'failed', failureReason: reason, updatedAt: new Date() })
          .where(and(eq(absenceNotices.id, id), eq(absenceNotices.status, 'preparing')));
      });
    }
  }
  return result;
}

/** "Notice 1 of 3 March 2027; notice 2 of …": the earlier notices a later one refers to. */
async function earlierWords(s: ScopedSession, caseId: string, before: number): Promise<string> {
  const notices = (await noticesOf(s, caseId)).filter((n) => n.step < before);
  if (notices.length === 0) return 'none';
  const sent = await s.tx
    .select({
      id: absenceDispatches.id,
      noticeId: absenceDispatches.noticeId,
      sentOn: absenceDispatches.sentOn,
    })
    .from(absenceDispatches)
    .where(
      and(
        eq(absenceDispatches.orgId, s.actor.orgId),
        eq(absenceDispatches.caseId, caseId),
        inArray(absenceDispatches.channel, ['registered_post', 'by_hand']),
      ),
    )
    .orderBy(asc(absenceDispatches.sentOn));
  const back = await s.tx
    .select({ dispatchId: absenceDeliveries.dispatchId })
    .from(absenceDeliveries)
    .where(
      and(
        eq(absenceDeliveries.orgId, s.actor.orgId),
        eq(absenceDeliveries.caseId, caseId),
        eq(absenceDeliveries.outcome, 'returned'),
      ),
    );
  const returned = new Set(back.map((x) => x.dispatchId));
  return notices
    .map((n) => {
      // A post that came back and was sent again is quoted by the day it went again.
      const of = sent.filter((x) => x.noticeId === n.id);
      const first = of.find((x) => !returned.has(x.id)) ?? of[0];
      return first ? `notice ${n.step} of ${longDate(first.sentOn)}` : null;
    })
    .filter(Boolean)
    .join('; ');
}

export const uploadInput = z.object({
  caseId: z.uuid(),
  /**
   * A scan of the postal receipt, the reply the person sent, or HR's note of a call: only the
   * person's own reply is a file they read.
   */
  purpose: z.enum(['proof', 'reply', 'note', 'enquiry', 'charge_sheet']),
  fileName: z.string().min(1).max(200),
  mediaType: z.string().max(120),
  sizeBytes: z.number().int().positive(),
});

const UPLOAD_TITLES = {
  proof: 'Proof of sending',
  reply: 'Reply received',
  note: 'Note of a call',
  enquiry: 'Record of the enquiry',
  charge_sheet: 'Charge sheet',
} as const;

/** Step 1 of an upload for a case: a signed PUT URL into the person's file. */
export async function requestAbsenceUpload(
  s: ScopedSession,
  raw: z.input<typeof uploadInput>,
  deps: DocumentDeps = {},
) {
  const input = uploadInput.parse(raw);
  requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.notice']);
  notClosed(row);
  const target = await uploadTarget(s, row, {
    title: UPLOAD_TITLES[input.purpose],
    fileName: input.fileName,
    forPerson: input.purpose === 'reply',
  });
  return requestUpload(
    uploader(s),
    { ...target, mediaType: input.mediaType, sizeBytes: input.sizeBytes },
    deps,
  );
}

/**
 * Step 2: the file is checked and becomes a document of this person; its id. `forPerson` says
 * whether the person may read it, and the upload must have been asked for that way.
 */
export async function completed(
  s: ScopedSession,
  row: AbsenceCaseRow,
  uploadId: string,
  forPerson: boolean,
  deps: DocumentDeps,
): Promise<{ documentId: string; versionId: string }> {
  const result = await completeUpload(uploader(s), uploadId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  const theirs = result.document.subjectUserId !== null;
  const login = await personLogin(s, row.personId);
  if (result.document.ownerEntityId !== row.personId || theirs !== (forPerson && login !== null))
    throw new NotFoundError();
  return { documentId: result.document.id, versionId: result.version.id };
}

export const dispatchInput = z.object({
  noticeId: z.uuid(),
  channel: z.enum(ABSENCE_CHANNELS),
  address: z.string().trim().min(5).max(500),
  sentOn: date,
  trackingNumber: z.string().trim().max(60).nullish(),
  witness: z.string().trim().max(120).nullish(),
  /** The completed upload of the postal receipt's scan. */
  uploadId: z.uuid().nullish(),
});

export async function recordDispatch(
  s: ScopedSession,
  raw: z.input<typeof dispatchInput>,
  deps: DocumentDeps = {},
): Promise<{ replyDueOn: string | null; emailQueued?: number; emailFailed?: boolean }> {
  const input = dispatchInput.parse(raw);
  const userId = requireUser(s);
  const [found] = await trustedSession(s)
    .tx.select({ caseId: absenceNotices.caseId })
    .from(absenceNotices)
    .where(and(eq(absenceNotices.orgId, s.actor.orgId), eq(absenceNotices.id, input.noticeId)));
  if (!found) throw new NotFoundError();
  const row = await actOn(s, found.caseId, p['offboarding.absence.notice']);
  stillOpen(row);
  const notices = await noticesOf(s, row.id);
  const notice = notices.find((n) => n.id === input.noticeId)!;
  if (notice.status !== 'ready' || !notice.documentId)
    throw new ConflictError('errors.offboarding.noticeNotReady');
  const today = await orgToday(s.tx, s.actor.orgId);
  const previous = notices.find((n) => n.step === notice.step - 1);
  // Not before the case, not in the future, and after the time to reply to the notice before.
  if (input.sentOn > today || input.sentOn < row.openedOn)
    throw new ValidationError('errors.offboarding.badSentDate');
  if (countsAsNotice(input.channel) && previous?.replyDueOn && input.sentOn <= previous.replyDueOn)
    throw new ValidationError('errors.offboarding.sentTooSoon');
  // Nor before its letter existed: a date cannot be written back.
  if (!notice.madeOn || input.sentOn < notice.madeOn)
    throw new ValidationError('errors.offboarding.sentBeforeLetter');
  const tracking = input.trackingNumber?.trim() || null;
  const witness = input.witness?.trim() || null;
  if (input.channel === 'registered_post' && (!tracking || !input.uploadId))
    throw new ValidationError('errors.offboarding.postProof');
  if (input.channel === 'by_hand' && !witness)
    throw new ValidationError('errors.offboarding.witnessNeeded');
  const proof = input.uploadId ? await completed(s, row, input.uploadId, false, deps) : null;

  const login = await personLogin(s, row.personId);
  // The product's e-mail goes to the person's sign-in; without one there is nothing to queue.
  if (input.channel === 'email' && (!login || !z.email().safeParse(input.address).success))
    throw new ValidationError('errors.offboarding.noEmailAddress');
  const counts = countsAsNotice(input.channel);
  const step = row.noticePlan.find((x) => x.step === notice.step)!;
  // Where the case counts from delivery, a posted notice starts no clock until it is delivered.
  const waitsForDelivery =
    input.channel === 'registered_post' && row.terms.replyClockFrom === 'delivery';
  const due =
    counts && !waitsForDelivery
      ? (notice.replyDueOn ?? replyDueOn(input.sentOn, step.replyDays))
      : null;
  // The e-mail is queued first, so that what is recorded is what happened.
  const sending = counts
    ? undefined
    : await notifyQuietly(
        s,
        absenceNotify.byEmail,
        [login],
        {},
        '/staff/me/exit',
        login ? new Map([[login, input.address]]) : undefined,
      );
  // Null is a fault (logged where it happened); none queued is the person's sign-in or a setting.
  const queued = sending === undefined ? null : (sending?.queued ?? 0);
  await trustedSession(s)
    .tx.insert(absenceDispatches)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      noticeId: notice.id,
      personId: row.personId,
      channel: input.channel,
      addressEnc: await sealJson(s, ABSENCE_ADDRESS_SEAL, input.address),
      sentOn: input.sentOn,
      trackingNumber: tracking,
      witness,
      proofDocumentId: proof?.documentId ?? null,
      proofVersionId: proof?.versionId ?? null,
      queuedCount: queued,
      createdBy: userId,
    });
  if (due && !notice.replyDueOn)
    await trustedSession(s)
      .tx.update(absenceNotices)
      .set({ replyDueOn: due })
      .where(eq(absenceNotices.id, notice.id));
  const happened = counts
    ? 'notice_sent'
    : queued
      ? 'notice_email_queued'
      : 'notice_email_not_sent';
  await absenceEvent(s, row, happened, {
    comment: String(notice.step),
    documentId: proof?.documentId ?? null,
  });
  await s.audit({
    action: `offboarding.absence.${happened}`,
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { step: notice.step, channel: input.channel, sentOn: input.sentOn, replyDueOn: due },
  });
  if (counts) await notifyQuietly(s, absenceNotify.sent, [login], {}, '/staff/me/exit');
  return {
    replyDueOn: due,
    ...(queued === null ? {} : { emailQueued: queued }),
    ...(sending === null ? { emailFailed: true } : {}),
  };
}

const replyText = z.string().trim().min(3).max(4000);

/** The person replies from their own sign-in. */
export async function replyToAbsence(
  s: ScopedSession,
  input: { caseId: string; text: string },
): Promise<void> {
  const userId = requireUser(s);
  if (!can(s, p['offboarding.exit.own'])) throw new AccessDeniedError();
  const text = replyText.parse(input.text);
  const mine = await myPersonId(s);
  const row = await absenceRow(s, input.caseId, { lock: true });
  if (!mine || row.personId !== mine) throw new NotFoundError();
  if (row.stage !== 'open' && row.stage !== 'deciding')
    throw new ConflictError('errors.offboarding.absenceNotOpen');
  const today = await orgToday(s.tx, s.actor.orgId);
  const file = await fileRecord(s, row, {
    title: 'Reply to an absence notice',
    fileName: `reply-${today}.txt`,
    text: `Reply written on screen on ${longDate(today)}\n\n${text}\n`,
    forPerson: true,
  });
  await saveReply(s, row, { way: 'self', receivedOn: today, text, ...file, userId });
  const [opened] = await trustedSession(s)
    .tx.select({ by: absenceCases.openedBy })
    .from(absenceCases)
    .where(eq(absenceCases.id, row.id));
  await notifyQuietly(
    s,
    absenceNotify.replied,
    [opened?.by],
    {},
    `/staff/people/exits/absence/${row.id}`,
  );
}

export const recordReplyInput = z.object({
  caseId: z.uuid(),
  way: z.enum(ABSENCE_REPLY_WAYS).exclude(['self']),
  receivedOn: date,
  text: replyText,
  /** The completed upload of the document received. */
  uploadId: z.uuid(),
});

/** HR records a reply received another way, with the document. */
export async function recordReply(
  s: ScopedSession,
  raw: z.input<typeof recordReplyInput>,
  deps: DocumentDeps = {},
): Promise<void> {
  const input = recordReplyInput.parse(raw);
  const userId = requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.notice']);
  notClosed(row);
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.receivedOn > today || input.receivedOn < row.absentFrom)
    throw new ValidationError('errors.offboarding.badReplyDate');
  const file = await completed(s, row, input.uploadId, input.way !== 'phone', deps);
  await saveReply(s, row, {
    way: input.way,
    receivedOn: input.receivedOn,
    text: input.text,
    ...file,
    userId,
  });
}

export const deliveryInput = z.object({
  dispatchId: z.uuid(),
  outcome: z.enum(ABSENCE_DELIVERY_OUTCOMES),
  on: date,
});

/**
 * What became of a posted notice: delivered, or returned undelivered. Where the case counts the time
 * to reply from delivery, delivery starts it and a returned post counts for nothing.
 */
export async function recordDelivery(
  s: ScopedSession,
  raw: z.input<typeof deliveryInput>,
): Promise<void> {
  const input = deliveryInput.parse(raw);
  const userId = requireUser(s);
  const [sent] = await trustedSession(s)
    .tx.select()
    .from(absenceDispatches)
    .where(
      and(eq(absenceDispatches.orgId, s.actor.orgId), eq(absenceDispatches.id, input.dispatchId)),
    );
  if (!sent) throw new NotFoundError();
  const row = await actOn(s, sent.caseId, p['offboarding.absence.notice']);
  notClosed(row);
  if (sent.channel !== 'registered_post') throw new ConflictError('errors.offboarding.notPosted');
  const today = await orgToday(s.tx, s.actor.orgId);
  if (input.on < sent.sentOn || input.on > today)
    throw new ValidationError('errors.offboarding.badDeliveryDate');
  const [known] = await trustedSession(s)
    .tx.select({ id: absenceDeliveries.id })
    .from(absenceDeliveries)
    .where(eq(absenceDeliveries.dispatchId, sent.id));
  if (known) throw new ConflictError('errors.offboarding.deliveryRecorded');
  await trustedSession(s).tx.insert(absenceDeliveries).values({
    orgId: s.actor.orgId,
    caseId: row.id,
    dispatchId: sent.id,
    personId: row.personId,
    outcome: input.outcome,
    on: input.on,
    createdBy: userId,
  });
  const notice = (await noticesOf(s, row.id)).find((n) => n.id === sent.noticeId)!;
  if (
    input.outcome === 'delivered' &&
    row.terms.replyClockFrom === 'delivery' &&
    !notice.replyDueOn
  ) {
    const step = row.noticePlan.find((x) => x.step === notice.step)!;
    await trustedSession(s)
      .tx.update(absenceNotices)
      .set({ replyDueOn: replyDueOn(input.on, step.replyDays) })
      .where(eq(absenceNotices.id, notice.id));
  }
  await absenceEvent(s, row, `notice_${input.outcome}`, { comment: String(notice.step) });
  await s.audit({
    action: `offboarding.absence.notice_${input.outcome}`,
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { step: notice.step, on: input.on },
  });
}

async function saveReply(
  s: ScopedSession,
  row: AbsenceCaseRow,
  reply: {
    way: string;
    receivedOn: string;
    text: string;
    documentId: string;
    versionId: string;
    userId: string;
  },
): Promise<void> {
  await trustedSession(s)
    .tx.insert(absenceReplies)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      receivedOn: reply.receivedOn,
      way: reply.way,
      textEnc: await sealJson(s, ABSENCE_REPLY_SEAL, reply.text),
      documentId: reply.documentId,
      versionId: reply.versionId,
      recordedBy: reply.userId,
    });
  await absenceEvent(s, row, 'reply', { documentId: reply.documentId });
  await s.audit({
    action: 'offboarding.absence.reply',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { way: reply.way, receivedOn: reply.receivedOn },
  });
}
