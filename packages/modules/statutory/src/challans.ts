import { and, desc, eq, inArray } from '@solarhr/db/orm';
import {
  approvalRequests,
  documents,
  statutoryChallans,
  statutoryFilings,
  users,
} from '@solarhr/db';
import {
  approveRequest,
  ConflictError,
  defineApprovalEntity,
  NotFoundError,
  rejectRequest,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import {
  completeUpload as coreCompleteUpload,
  registerDocumentOwner,
  requestOwnedUpload,
} from '@solarhr/core/documents';
import { AUDIT, CHALLAN_ENTITY, DOC_OWNER, DOC_TYPES } from './constants';
import { delegated, orgDays, require_, sealJson, unsealJson, type FileDeps } from './context';
import { SEAL } from './constants';
import { obligationsResource } from './resources';
import { amountDue, monthLabel, type FilingKind, type FilingTotals } from './pure';
import { payrollRunToday } from '@solarhr/module-payroll-run';

/*
 * Challan and proof. Recording that a filing was filed or paid is a money record: it is pending until
 * a second person confirms it through the approval engine, and the person who recorded it can never
 * be that person (the engine refuses, and so does the database). What was paid is compared with what
 * was due; a difference must be explained in words.
 */

export interface ChallanView {
  id: string;
  obligationId: string;
  kind: 'filed' | 'paid';
  eventDate: string;
  referenceNo: string;
  bankReference: string | null;
  /** Paise as text. */
  amount: string | null;
  dueAmount: string | null;
  difference: string | null;
  differenceReason: string | null;
  status: 'pending' | 'confirmed' | 'rejected' | 'withdrawn';
  recordedBy: string | null;
  /** The organisation's dates (never the UTC date of an instant). */
  recordedOn: string;
  decidedBy: string | null;
  decidedOn: string | null;
  decisionComment: string | null;
  proof: { documentId: string; fileName: string } | null;
  approvalRequestId: string | null;
  /** The signed-in person recorded it (and so cannot confirm it). */
  mine: boolean;
}

const WORDS: Record<string, string> = {
  pf: 'PF',
  esi: 'ESI',
  pt: 'professional tax',
  lwf: 'labour welfare fund',
  tds_deposit: 'TDS deposit',
  tds_quarterly: 'TDS return',
};

async function viewsOf(
  s: ScopedSession,
  rows: (typeof statutoryChallans.$inferSelect)[],
): Promise<ChallanView[]> {
  if (rows.length === 0) return [];
  const dayOf = await orgDays(s);
  const ids = [
    ...new Set(rows.flatMap((r) => [r.recordedBy, r.decidedBy]).filter((x): x is string => !!x)),
  ];
  const names = new Map(
    (
      await s.tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, ids)))
    ).map((u) => [u.id, u.name]),
  );
  const proofIds = rows.map((r) => r.proofDocumentId).filter((x): x is string => !!x);
  const proofs = proofIds.length
    ? new Map(
        (
          await s.tx
            .select({ id: documents.id, title: documents.title })
            .from(documents)
            .where(and(eq(documents.orgId, s.actor.orgId), inArray(documents.id, proofIds)))
        ).map((d) => [d.id, d.title]),
      )
    : new Map<string, string>();
  const requests = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, CHALLAN_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt));
  const requestOf = new Map<string, string>();
  for (const r of requests) if (!requestOf.has(r.entityId)) requestOf.set(r.entityId, r.id);
  return rows.map((r) => ({
    id: r.id,
    obligationId: r.obligationId,
    kind: r.kind as 'filed' | 'paid',
    eventDate: r.eventDate,
    referenceNo: r.referenceNo,
    bankReference: r.bankReference,
    amount: r.amountPaise === null ? null : r.amountPaise.toString(),
    dueAmount: r.dueAmountPaise === null ? null : r.dueAmountPaise.toString(),
    difference:
      r.amountPaise !== null && r.dueAmountPaise !== null
        ? (r.amountPaise - r.dueAmountPaise).toString()
        : null,
    differenceReason: r.differenceReason,
    status: r.status as ChallanView['status'],
    recordedBy: names.get(r.recordedBy) ?? null,
    recordedOn: dayOf(r.recordedAt) ?? '',
    decidedBy: r.decidedBy ? (names.get(r.decidedBy) ?? null) : null,
    decidedOn: dayOf(r.decidedAt),
    decisionComment: r.decisionComment,
    proof: r.proofDocumentId
      ? { documentId: r.proofDocumentId, fileName: proofs.get(r.proofDocumentId) ?? '' }
      : null,
    approvalRequestId: requestOf.get(r.id) ?? null,
    mine: r.recordedBy === s.actor.userId,
  }));
}

/** The challan trail of an obligation, newest first. Needs `statutory.filing.read`. */
export async function listChallans(
  s: ScopedSession,
  input: { obligationId: string },
): Promise<ChallanView[]> {
  require_(s, 'statutory.filing.read');
  const ob = await s.get(obligationsResource, input.obligationId);
  const rows = await s.tx
    .select()
    .from(statutoryChallans)
    .where(
      and(eq(statutoryChallans.orgId, s.actor.orgId), eq(statutoryChallans.obligationId, ob.id)),
    )
    .orderBy(desc(statutoryChallans.recordedAt));
  return viewsOf(s, rows);
}

// ---------------------------------------------------------------------------------------------
// Proof upload (the client puts the file straight to the store; the module sets the owner)

/** Step 1 of uploading a challan or acknowledgement: a signed URL for an obligation's proof. Needs `statutory.challan.record`. */
export async function requestProofUpload(
  s: ScopedSession,
  input: { obligationId: string; fileName: string; mediaType: string; sizeBytes: number },
  deps: FileDeps = {},
) {
  require_(s, 'statutory.challan.record');
  const ob = await s.get(obligationsResource, input.obligationId);
  return requestOwnedUpload(
    delegated(s, ['documents.document.upload']),
    {
      typeKey: DOC_TYPES.proof,
      ownerEntityType: DOC_OWNER,
      ownerEntityId: ob.id,
      title: `Proof ${WORDS[ob.kind] ?? ob.kind} ${monthLabel(ob.periodFrom)}`,
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
    },
    deps,
  );
}

/** Step 2: the server checks the uploaded file and attaches it. Returns the document id to put on the challan record. */
export async function completeProofUpload(
  s: ScopedSession,
  input: { intentId: string },
  deps: FileDeps = {},
): Promise<{ status: 'completed'; documentId: string } | { status: 'rejected'; code: string }> {
  require_(s, 'statutory.challan.record');
  const result = await coreCompleteUpload(
    delegated(s, ['documents.document.upload']),
    input.intentId,
    deps,
  );
  return result.status === 'completed'
    ? { status: 'completed', documentId: result.document.id }
    : { status: 'rejected', code: result.code };
}

let ownerRegistered = false;
function registerOwner(): void {
  if (ownerRegistered) return;
  ownerRegistered = true;
  registerDocumentOwner(DOC_OWNER, async (s, ownerId) => {
    try {
      const ob = await s.get(obligationsResource, ownerId);
      return { legalEntityId: ob.legalEntityId, departmentId: null, subjectUserId: null };
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Record, confirm

export interface RecordInput {
  obligationId: string;
  kind: 'filed' | 'paid';
  eventDate: string;
  referenceNo: string;
  /** Paise as text; required for `paid`. */
  amount?: string | undefined;
  bankReference?: string | undefined;
  differenceReason?: string | undefined;
  proofDocumentId?: string | undefined;
}

/**
 * Records that an obligation was filed or paid, with the challan or acknowledgement number and,
 * for a payment, the amount (compared with what the filing said was due: a difference needs a
 * reason). The record waits for a second person. Needs `statutory.challan.record`.
 */
export async function recordChallan(s: ScopedSession, input: RecordInput): Promise<ChallanView> {
  require_(s, 'statutory.challan.record');
  const ob = await s.get(obligationsResource, input.obligationId);
  if (input.kind !== 'filed' && input.kind !== 'paid')
    throw new ValidationError('errors.statutory.challanKind');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.eventDate))
    throw new ValidationError('errors.core.badDate');
  const today = await payrollRunToday(s);
  if (input.eventDate > today) throw new ValidationError('errors.statutory.futureDate');
  const reference = input.referenceNo.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9\-/_ ]{2,39}$/.test(reference))
    throw new ValidationError('errors.statutory.reference');
  const bankReference = input.bankReference?.trim() || null;
  if (bankReference && !/^[A-Za-z0-9][A-Za-z0-9\-/_ ]{2,39}$/.test(bankReference))
    throw new ValidationError('errors.statutory.reference');
  let amount: bigint | null = null;
  if (input.kind === 'paid') {
    if (!input.amount || !/^\d{1,15}$/.test(input.amount))
      throw new ValidationError('errors.statutory.amount');
    amount = BigInt(input.amount);
  }
  const [filing] = await s.tx
    .select()
    .from(statutoryFilings)
    .where(
      and(eq(statutoryFilings.orgId, s.actor.orgId), eq(statutoryFilings.obligationId, ob.id)),
    );
  let due: bigint | null = null;
  if (['pf', 'esi', 'pt', 'lwf'].includes(ob.kind)) {
    if (!filing || filing.status === 'open' || !filing.totalsEnc)
      throw new ConflictError('errors.statutory.notPrepared');
    if (input.kind === 'filed' && filing.status !== 'prepared')
      throw new ConflictError('errors.statutory.alreadyFiled');
    if (input.kind === 'paid' && filing.status === 'paid')
      throw new ConflictError('errors.statutory.alreadyPaid');
    due = amountDue(
      ob.kind as FilingKind,
      await unsealJson<FilingTotals>(s, SEAL.totals, filing.totalsEnc),
    );
  }
  const reason = input.differenceReason?.trim() || null;
  if (amount !== null && due !== null && amount !== due) {
    if (!reason || reason.length < 10)
      throw new ValidationError('errors.statutory.differenceReason');
  }
  if (input.proofDocumentId) {
    const [doc] = await s.tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.orgId, s.actor.orgId),
          eq(documents.id, input.proofDocumentId),
          eq(documents.ownerEntityType, DOC_OWNER),
          eq(documents.ownerEntityId, ob.id),
        ),
      );
    if (!doc) throw new NotFoundError();
  }
  const [live] = await s.tx
    .select({ id: statutoryChallans.id })
    .from(statutoryChallans)
    .where(
      and(
        eq(statutoryChallans.obligationId, ob.id),
        eq(statutoryChallans.kind, input.kind),
        inArray(statutoryChallans.status, ['pending', 'confirmed']),
      ),
    );
  if (live) throw new ConflictError('errors.statutory.alreadyRecorded');
  const [row] = await s.tx
    .insert(statutoryChallans)
    .values({
      orgId: s.actor.orgId,
      obligationId: ob.id,
      legalEntityId: ob.legalEntityId,
      kind: input.kind,
      eventDate: input.eventDate,
      referenceNo: reference,
      bankReference,
      amountPaise: amount,
      dueAmountPaise: due,
      differenceReason: amount !== null && due !== null && amount !== due ? reason : null,
      proofDocumentId: input.proofDocumentId ?? null,
      recordedBy: s.actor.userId!,
    })
    .returning();
  await submitForApproval(s, {
    entityType: CHALLAN_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Confirm ${WORDS[ob.kind] ?? ob.kind} ${input.kind === 'paid' ? 'payment' : 'filing'} record for ${monthLabel(ob.periodFrom)}`,
    facts: { legalEntityId: ob.legalEntityId },
  });
  await s.audit({
    action: 'statutory.challan.recorded',
    entityType: AUDIT.challan,
    entityId: row!.id,
    metadata: {
      obligationId: ob.id,
      obligation: ob.kind,
      state: ob.stateCode,
      period: ob.periodFrom,
      kind: input.kind,
      amount: amount === null ? null : amount.toString(),
      due: due === null ? null : due.toString(),
      difference: amount !== null && due !== null ? (amount - due).toString() : null,
    },
  });
  void sealJson;
  return (await viewsOf(s, [row!]))[0]!;
}

async function requestIdOf(s: ScopedSession, challanId: string): Promise<string> {
  const [r] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, CHALLAN_ENTITY),
        eq(approvalRequests.entityId, challanId),
        eq(approvalRequests.status, 'pending'),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt));
  if (!r) throw new ConflictError('errors.statutory.notWaiting');
  return r.id;
}

async function challanOf(s: ScopedSession, id: string) {
  const [row] = await s.tx
    .select()
    .from(statutoryChallans)
    .where(and(eq(statutoryChallans.orgId, s.actor.orgId), eq(statutoryChallans.id, id)));
  if (!row) throw new NotFoundError();
  await s.get(obligationsResource, row.obligationId);
  return row;
}

/** Confirms a record made by someone else (the approval engine refuses its recorder). Needs `statutory.challan.confirm`. */
export async function confirmChallan(
  s: ScopedSession,
  input: { challanId: string },
): Promise<ChallanView> {
  require_(s, 'statutory.challan.confirm');
  const row = await challanOf(s, input.challanId);
  if (row.status !== 'pending') throw new ConflictError('errors.statutory.notWaiting');
  await approveRequest(s, await requestIdOf(s, row.id), { comment: null });
  return (await viewsOf(s, [await challanOf(s, row.id)]))[0]!;
}

/** Turns a record down with a reason; it can be recorded again. Needs `statutory.challan.confirm`. */
export async function rejectChallan(
  s: ScopedSession,
  input: { challanId: string; comment: string },
): Promise<ChallanView> {
  require_(s, 'statutory.challan.confirm');
  const row = await challanOf(s, input.challanId);
  if (row.status !== 'pending') throw new ConflictError('errors.statutory.notWaiting');
  await rejectRequest(s, await requestIdOf(s, row.id), { comment: input.comment });
  return (await viewsOf(s, [await challanOf(s, row.id)]))[0]!;
}

/** The recorder takes a pending record back. Needs `statutory.challan.record`. */
export async function withdrawChallan(
  s: ScopedSession,
  input: { challanId: string },
): Promise<ChallanView> {
  require_(s, 'statutory.challan.record');
  const row = await challanOf(s, input.challanId);
  if (row.status !== 'pending') throw new ConflictError('errors.statutory.notWaiting');
  await withdrawRequest(s, await requestIdOf(s, row.id), { comment: null });
  return (await viewsOf(s, [await challanOf(s, row.id)]))[0]!;
}

/** The obligation a challan belongs to, for the inbox's link to a confirmation waiting. Needs `statutory.filing.read`. */
export async function challanObligation(
  s: ScopedSession,
  input: { challanId: string },
): Promise<{ obligationId: string }> {
  require_(s, 'statutory.filing.read');
  const row = await challanOf(s, input.challanId);
  return { obligationId: row.obligationId };
}

let registered = false;
/** Declares the challan confirmation with the approval engine and the owner of proof documents. Idempotent. */
export function registerChallanApprovals(): void {
  if (registered) return;
  registered = true;
  registerOwner();
  defineApprovalEntity({
    entityType: CHALLAN_ENTITY,
    subject: 'none',
    noSubjectReason: "A challan is the organisation's own payment or filing, not about one person.",
    readPermission: 'statutory.filing.read',
    onApproved: async ({ session, trusted, request }) => {
      const [row] = await trusted.tx
        .select()
        .from(statutoryChallans)
        .where(eq(statutoryChallans.id, request.entityId))
        .for('update');
      if (!row || row.status !== 'pending') throw new ConflictError('errors.statutory.notWaiting');
      if (row.recordedBy === session.actor.userId)
        throw new ConflictError('errors.statutory.recorderCannotConfirm');
      await trusted.tx
        .update(statutoryChallans)
        .set({ status: 'confirmed', decidedBy: session.actor.userId, decidedAt: new Date() })
        .where(eq(statutoryChallans.id, row.id));
      const [filing] = await trusted.tx
        .select()
        .from(statutoryFilings)
        .where(eq(statutoryFilings.obligationId, row.obligationId))
        .for('update');
      if (filing) {
        if (row.kind === 'filed' && filing.status === 'prepared')
          await trusted.tx
            .update(statutoryFilings)
            .set({ status: 'filed', filedBy: row.recordedBy, filedAt: row.recordedAt })
            .where(eq(statutoryFilings.id, filing.id));
        if (row.kind === 'paid' && (filing.status === 'prepared' || filing.status === 'filed'))
          await trusted.tx
            .update(statutoryFilings)
            .set({ status: 'paid', paidBy: row.recordedBy, paidAt: row.recordedAt })
            .where(eq(statutoryFilings.id, filing.id));
      }
      await session.audit({
        action: 'statutory.challan.confirmed',
        entityType: AUDIT.challan,
        entityId: row.id,
        metadata: { obligationId: row.obligationId, kind: row.kind },
      });
    },
    onRejected: undo('rejected'),
    onSentBack: undo('rejected'),
    onWithdrawn: undo('withdrawn'),
  });
}

function undo(status: 'rejected' | 'withdrawn') {
  return async ({
    session,
    trusted,
    request,
    comment,
  }: {
    session: ScopedSession;
    trusted: ScopedSession;
    request: { entityId: string };
    comment: string | null;
  }) => {
    const [row] = await trusted.tx
      .select()
      .from(statutoryChallans)
      .where(eq(statutoryChallans.id, request.entityId))
      .for('update');
    if (!row || row.status !== 'pending') return;
    await trusted.tx
      .update(statutoryChallans)
      .set({
        status,
        decidedBy: session.actor.userId,
        decidedAt: new Date(),
        decisionComment: comment,
      })
      .where(eq(statutoryChallans.id, row.id));
    await session.audit({
      action: `statutory.challan.${status}`,
      entityType: AUDIT.challan,
      entityId: row.id,
      metadata: { obligationId: row.obligationId, kind: row.kind },
    });
  };
}
