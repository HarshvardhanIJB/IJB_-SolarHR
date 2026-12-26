import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, notExists } from '@solarhr/db/orm';
import { billCaptures, billReads, expenseBills } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { requestDownload, requestUpload, type DocumentDeps } from '@solarhr/core/documents';
import { BILL_DOCUMENT_TYPE, BILL_OWNER_TYPE, MAX_BILLS_PER_CLAIM, AUDIT } from '../constants';
import type { ClaimStatus } from '../constants';
import { editableClaim, type BillUploadInput } from '../claims';
import { now as clockNow } from '../clock';
import { delegated, trustedSession } from '../person';
import { EDITABLE } from '../pure';
import { readerConfigFrom, type ReaderConfig } from '../reader/reader';
import { queueRead, readsOf } from '../reader/service';
import type { ClaimRow } from '../trail';
import {
  commitBillPhoto,
  NO_POSITION,
  type CaptureRow,
  type PositionInput,
  type Refused,
} from './capture';
import { photoView, type BillPhotoView } from './views';

/*
 * A bill that starts from its photo: the file is uploaded for a line that does not exist yet (its
 * id is reserved), read if reading is on, and becomes a line only when the person has looked at
 * what was read and saved it. Nothing is added to a claim without that.
 */

async function photoClaim(s: ScopedSession, claimId: string, lock: boolean): Promise<ClaimRow> {
  const claim = await editableClaim(s, claimId, lock);
  if (!EDITABLE.includes(claim.status as ClaimStatus))
    throw new ConflictError('errors.expenses.notEditable');
  return claim;
}

/** Captures of a claim that no line was made from yet and that were not put aside. */
async function pendingCaptures(s: ScopedSession, claimId: string): Promise<CaptureRow[]> {
  return s.tx
    .select()
    .from(billCaptures)
    .where(
      and(
        eq(billCaptures.orgId, s.actor.orgId),
        eq(billCaptures.claimId, claimId),
        eq(billCaptures.ownerKind, 'expense_bill'),
        isNull(billCaptures.discardedAt),
        notExists(
          s.tx
            .select({ id: expenseBills.id })
            .from(expenseBills)
            .where(eq(expenseBills.id, billCaptures.ownerId)),
        ),
      ),
    )
    .orderBy(asc(billCaptures.capturedAt));
}

export async function requestBillPhoto(
  s: ScopedSession,
  claimId: string,
  input: BillUploadInput,
  deps: DocumentDeps = {},
) {
  const claim = await photoClaim(s, claimId, false);
  const lines = await s.tx
    .select({ id: expenseBills.id })
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claim.id));
  const pending = await pendingCaptures(s, claim.id);
  if (lines.length + pending.length >= MAX_BILLS_PER_CLAIM)
    throw new ValidationError('errors.expenses.tooManyBills');
  const billId = randomUUID();
  const ticket = await requestUpload(
    delegated(s, ['documents.document.upload']),
    {
      typeKey: BILL_DOCUMENT_TYPE,
      ownerEntityType: BILL_OWNER_TYPE,
      ownerEntityId: billId,
      subjectUserId: claim.personId,
      legalEntityId: claim.legalEntityId,
      departmentId: claim.departmentId,
      title: `Bill photo of ${claim.serial ?? 'a draft claim'}`,
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
      expiresOn: null,
    },
    deps,
  );
  return { billId, ticket };
}

export interface PendingPhoto extends BillPhotoView {
  billId: string;
}

export async function completeBillPhoto(
  s: ScopedSession,
  input: { claimId: string; billId: string; intentId: string; position?: PositionInput },
  deps: DocumentDeps = {},
  config: ReaderConfig = readerConfigFrom(process.env),
): Promise<(PendingPhoto & { rejected?: undefined }) | Refused> {
  const claim = await photoClaim(s, input.claimId, true);
  // A reserved id only: the file of an existing line is added through that line.
  const [taken] = await s.tx
    .select({ id: expenseBills.id })
    .from(expenseBills)
    .where(eq(expenseBills.id, input.billId));
  if (taken) throw new NotFoundError();
  const stored = await commitBillPhoto(
    s,
    {
      intentId: input.intentId,
      owner: {
        ownerKind: 'expense_bill',
        ownerEntityType: BILL_OWNER_TYPE,
        ownerId: input.billId,
        claimId: claim.id,
        personId: claim.personId,
        legalEntityId: claim.legalEntityId,
      },
      documents: delegated(s, ['documents.document.upload']),
      position: input.position ?? NO_POSITION,
    },
    deps,
  );
  if (stored.rejected !== undefined) return { rejected: stored.rejected };
  const { capture } = stored;
  const read = await queueRead(s, capture, config);
  return {
    billId: capture.ownerId,
    ...(await photoView(s, claim, capture, read ?? undefined)),
  };
}

/** The photos still waiting to become lines, oldest first. */
export async function pendingPhotos(s: ScopedSession, claimId: string): Promise<PendingPhoto[]> {
  const claim = await editableClaim(s, claimId, false);
  const captures = await pendingCaptures(s, claim.id);
  const reads = await readsOf(
    s,
    captures.map((c) => c.id),
  );
  const out: PendingPhoto[] = [];
  for (const capture of captures) {
    out.push({
      billId: capture.ownerId,
      ...(await photoView(s, claim, capture, reads.get(capture.id))),
    });
  }
  return out;
}

async function ownPending(s: ScopedSession, captureId: string): Promise<CaptureRow> {
  const [capture] = await s.tx
    .select()
    .from(billCaptures)
    .where(and(eq(billCaptures.orgId, s.actor.orgId), eq(billCaptures.id, captureId)));
  if (!capture?.claimId || capture.ownerKind !== 'expense_bill') throw new NotFoundError();
  await editableClaim(s, capture.claimId, false);
  return capture;
}

/** A short-lived link to a waiting photo, so it can be read beside the fields. */
export async function billPhotoDownload(
  s: ScopedSession,
  captureId: string,
  deps: DocumentDeps = {},
) {
  const capture = await ownPending(s, captureId);
  await s.audit({
    action: 'expenses.bill.file_download',
    entityType: AUDIT.bill,
    entityId: capture.ownerId,
    metadata: { documentId: capture.documentId },
  });
  return requestDownload(trustedSession(s), capture.documentId, {}, deps);
}

/**
 * The person types instead of waiting: what the reader may still say is not used. Returns the photo
 * as it now stands, because the reading may have finished first and then it is there to be checked,
 * not to be confirmed by a form that never showed it.
 */
export async function stopReading(s: ScopedSession, captureId: string): Promise<PendingPhoto> {
  const capture = await ownPending(s, captureId);
  await s.tx
    .update(billReads)
    .set({ state: 'abandoned', errorCode: 'typed', finishedAt: clockNow() })
    .where(
      and(
        eq(billReads.orgId, s.actor.orgId),
        eq(billReads.captureId, capture.id),
        inArray(billReads.state, ['queued', 'running']),
      ),
    );
  const claim = await editableClaim(s, capture.claimId!, false);
  const reads = await readsOf(s, [capture.id]);
  return {
    billId: capture.ownerId,
    ...(await photoView(s, claim, capture, reads.get(capture.id))),
  };
}

/** Puts an unused photo aside. The file and its capture stay; no line is made from it. */
export async function discardBillPhoto(s: ScopedSession, captureId: string): Promise<void> {
  const capture = await ownPending(s, captureId);
  const pending = await pendingCaptures(s, capture.claimId!);
  if (!pending.some((c) => c.id === capture.id))
    throw new ConflictError('errors.expenses.notEditable');
  await s.tx
    .update(billCaptures)
    .set({ discardedAt: clockNow() })
    .where(eq(billCaptures.id, capture.id));
  await s.audit({
    action: 'expenses.bill.photo_discarded',
    entityType: AUDIT.bill,
    entityId: capture.ownerId,
  });
}
