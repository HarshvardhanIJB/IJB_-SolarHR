import { and, eq, inArray } from '@solarhr/db/orm';
import {
  documentUploadIntents,
  pettyCashDrafts,
  pettyCashReplenishmentLines,
  pettyCashReplenishments,
  pettyCashVouchers,
  type PettyFlag,
} from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { requestDownload, requestUpload, type DocumentDeps } from '@solarhr/core/documents';
import {
  NO_POSITION,
  capturesOf,
  commitBillPhoto,
  confirmRead,
  dimensionsOn,
  queueRead,
  readsOf,
  type DimensionKind,
  type PositionInput,
  type ReaderConfig,
} from '@solarhr/module-expenses';
import {
  custodianFloat,
  delegated,
  isCustodian,
  lockFloat,
  mayManage,
  orgToday,
  readableFloat,
  trustedSession,
  type FloatRow,
} from './access';
import { cashWarning, type CashLimit } from './cash-limit';
import {
  AUDIT,
  BILL_DOCUMENT_TYPE,
  BILL_OWNER_TYPE,
  CANCEL_ENTITY,
  VOUCHER_ENTITY,
  type VoucherType,
} from './constants';
import { billHash, findDuplicates, newFlags, type DraftRow } from './duplicate';
import { assertCanPost, insertVoucher, settingsNow } from './posting';
import { changesResource } from './resources';

export const MAX_AMOUNT_PAISE = 100_000_000_00n;

export interface DraftInput {
  floatId: string;
  draftId?: string | null | undefined;
  type: VoucherType;
  /** The day the money changed hands: earlier than today for a missed entry. */
  txnDate: string;
  party: string;
  purpose: string;
  categoryCode: string;
  amountPaise: bigint;
  billNumber?: string | null | undefined;
  projectCode?: string | null | undefined;
  costCentreCode?: string | null | undefined;
  /** The custodian took the values read from the photo: what is saved now confirms or corrects them. */
  fromReading?: boolean | undefined;
}

const isDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/**
 * The earliest date a voucher on this float may state: not before its first cash, and not more than
 * the setting's days back.
 */
export async function earliestDate(
  s: ScopedSession,
  floatId: string,
  today: string,
): Promise<string> {
  const [first] = await s.tx
    .select({ day: pettyCashVouchers.postingDate })
    .from(pettyCashVouchers)
    .where(and(eq(pettyCashVouchers.orgId, s.actor.orgId), eq(pettyCashVouchers.floatId, floatId)))
    .orderBy(pettyCashVouchers.seq)
    .limit(1);
  const opened = first?.day ?? today;
  const { backdateLimitDays } = await settingsNow(s);
  const back = new Date(Date.parse(`${today}T00:00:00Z`) - backdateLimitDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return opened > back ? opened : back;
}

async function assertDate(s: ScopedSession, floatId: string, txnDate: string): Promise<void> {
  const today = await orgToday(s);
  if (!isDate(txnDate) || txnDate > today) {
    throw new ValidationError('errors.pettycash.badDate');
  }
  if (txnDate < (await earliestDate(s, floatId, today))) {
    throw new ValidationError('errors.pettycash.tooFarBack');
  }
}

async function validate(s: ScopedSession, input: DraftInput): Promise<void> {
  await assertDate(s, input.floatId, input.txnDate);
  const party = input.party.trim();
  const purpose = input.purpose.trim();
  if (party.length < 2 || party.length > 120) {
    throw new ValidationError('errors.pettycash.partyLength');
  }
  if (purpose.length < 3 || purpose.length > 300) {
    throw new ValidationError('errors.pettycash.purposeLength');
  }
  if (input.amountPaise <= 0n || input.amountPaise > MAX_AMOUNT_PAISE) {
    throw new ValidationError('errors.pettycash.badAmount');
  }
  if ((input.billNumber?.length ?? 0) > 60) {
    throw new ValidationError('errors.pettycash.billNumberLength');
  }
  const categories = await dimensionsOn(s, 'category', input.txnDate);
  if (!categories.has(input.categoryCode)) {
    throw new ValidationError('errors.pettycash.unknownCategory');
  }
  for (const [kind, code] of [
    ['project', input.projectCode],
    ['cost_centre', input.costCentreCode],
  ] as [DimensionKind, string | null | undefined][]) {
    if (code && !(await dimensionsOn(s, kind, input.txnDate)).has(code)) {
      throw new ValidationError('errors.pettycash.unknownDimension');
    }
  }
}

async function draftRow(s: ScopedSession, draftId: string, lock = false): Promise<DraftRow> {
  const query = s.tx
    .select()
    .from(pettyCashDrafts)
    .where(and(eq(pettyCashDrafts.orgId, s.actor.orgId), eq(pettyCashDrafts.id, draftId)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  return row;
}

/** The custodian's own draft, with the float locked first (the order every writer uses). */
async function ownDraft(s: ScopedSession, draftId: string) {
  const found = await draftRow(s, draftId);
  const float = await custodianFloat(s, found.floatId);
  return { float, draft: await draftRow(s, draftId, true) };
}

export async function saveDraft(s: ScopedSession, input: DraftInput): Promise<DraftRow> {
  const float = await custodianFloat(s, input.floatId);
  await validate(s, input);
  const values = {
    type: input.type,
    txnDate: input.txnDate,
    party: input.party.trim(),
    purpose: input.purpose.trim(),
    categoryCode: input.categoryCode,
    amountPaise: input.amountPaise,
    billNumber: input.billNumber?.trim() || null,
    projectCode: input.projectCode || null,
    costCentreCode: input.costCentreCode || null,
    updatedBy: s.actor.userId,
  };
  if (input.draftId) {
    const draft = await draftRow(s, input.draftId, true);
    if (draft.floatId !== float.id || draft.status !== 'draft') {
      throw new ConflictError('errors.pettycash.notEditable');
    }
    // A reason was given for the bill as it was: a changed one is asked about again.
    const another =
      values.party !== draft.party ||
      values.billNumber !== draft.billNumber ||
      values.txnDate !== draft.txnDate ||
      values.amountPaise !== draft.amountPaise;
    const [row] = await s.tx
      .update(pettyCashDrafts)
      .set({ ...values, ...(another ? { duplicateReason: null } : {}) })
      .where(eq(pettyCashDrafts.id, draft.id))
      .returning();
    await s.audit({
      action: 'pettycash.draft.update',
      entityType: AUDIT.draft,
      entityId: draft.id,
    });
    if (input.fromReading) await confirmPhoto(s, row!);
    return row!;
  }
  const [row] = await s.tx
    .insert(pettyCashDrafts)
    .values({
      ...values,
      orgId: s.actor.orgId,
      floatId: float.id,
      legalEntityId: float.legalEntityId,
      custodianPersonId: float.custodianPersonId,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({ action: 'pettycash.draft.create', entityType: AUDIT.draft, entityId: row!.id });
  return row!;
}

export async function discardDraft(s: ScopedSession, draftId: string): Promise<void> {
  const { draft } = await ownDraft(s, draftId);
  if (draft.status !== 'draft' && draft.status !== 'approved') {
    throw new ConflictError('errors.pettycash.notEditable');
  }
  await s.tx
    .update(pettyCashDrafts)
    .set({ status: 'discarded', updatedBy: s.actor.userId })
    .where(eq(pettyCashDrafts.id, draft.id));
  await s.audit({ action: 'pettycash.draft.discard', entityType: AUDIT.draft, entityId: draft.id });
}

/** The custodian holds no document permission of their own for these bills (they name no person). */
const DOCUMENT_GRANTS = ['documents.document.upload', 'documents.document.read'];

/** Step 1 of attaching a bill (a phone photo or a PDF): checks, then a signed PUT URL. */
export async function requestBillUpload(
  s: ScopedSession,
  draftId: string,
  input: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) {
  const { float, draft } = await ownDraft(s, draftId);
  if (draft.status !== 'draft') throw new ConflictError('errors.pettycash.notEditable');
  return requestUpload(
    delegated(s, DOCUMENT_GRANTS),
    {
      typeKey: BILL_DOCUMENT_TYPE,
      ownerEntityType: BILL_OWNER_TYPE,
      ownerEntityId: draft.id,
      subjectUserId: null,
      legalEntityId: float.legalEntityId,
      departmentId: null,
      title: `Petty cash bill ${float.code}`,
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
      expiresOn: null,
      ...(draft.documentId ? { documentId: draft.documentId } : {}),
    },
    deps,
  );
}

/** Step 2: the server checks the uploaded file, captures it and links it to the draft. */
export async function completeBillUpload(
  s: ScopedSession,
  draftId: string,
  intentId: string,
  deps: DocumentDeps = {},
  position: PositionInput = NO_POSITION,
  config?: ReaderConfig,
): Promise<{ documentId: string; rejected?: undefined } | { rejected: string }> {
  const { float, draft } = await ownDraft(s, draftId);
  if (draft.status !== 'draft') throw new ConflictError('errors.pettycash.notEditable');
  // Only an upload asked for this draft becomes its bill.
  const [intent] = await s.tx
    .select({ id: documentUploadIntents.id })
    .from(documentUploadIntents)
    .where(
      and(
        eq(documentUploadIntents.orgId, s.actor.orgId),
        eq(documentUploadIntents.id, intentId),
        eq(documentUploadIntents.ownerEntityType, BILL_OWNER_TYPE),
        eq(documentUploadIntents.ownerEntityId, draft.id),
      ),
    );
  if (!intent) throw new NotFoundError('errors.pettycash.notFound');
  const stored = await commitBillPhoto(
    s,
    {
      intentId,
      owner: {
        ownerKind: 'petty_draft',
        ownerEntityType: BILL_OWNER_TYPE,
        ownerId: draft.id,
        floatId: float.id,
        personId: float.custodianPersonId,
        legalEntityId: float.legalEntityId,
      },
      documents: delegated(s, DOCUMENT_GRANTS),
      position,
    },
    deps,
  );
  if (stored.rejected !== undefined) return { rejected: stored.rejected };
  const { documentId, capture } = stored;
  await queueRead(s, capture, config);
  await s.tx
    .update(pettyCashDrafts)
    .set({ documentId, duplicateReason: null, updatedBy: s.actor.userId })
    .where(eq(pettyCashDrafts.id, draft.id));
  await s.audit({
    action: 'pettycash.draft.bill_added',
    entityType: AUDIT.draft,
    entityId: draft.id,
    metadata: { documentId },
  });
  return { documentId };
}

/** The custodian used the values read and saved: what was proposed is now confirmed or corrected. */
async function confirmPhoto(s: ScopedSession, draft: DraftRow): Promise<void> {
  const capture = (await capturesOf(s, [draft.id])).get(draft.id);
  if (!capture || capture.replaced) return;
  const read = (await readsOf(s, [capture.id])).get(capture.id);
  if (read?.state !== 'done') return;
  await confirmRead(s, read, {
    amountPaise: draft.amountPaise.toString(),
    billDate: draft.txnDate,
    vendor: draft.party,
    billNumber: draft.billNumber ?? '',
    categoryCode: draft.categoryCode,
  });
}

/** A short-lived link to the bill of a draft or voucher, for whoever may read the float. */
export async function billDownload(
  s: ScopedSession,
  input: { voucherId?: string | null | undefined; draftId?: string | null | undefined },
  deps: DocumentDeps = {},
) {
  let found: { floatId: string; documentId: string | null } | undefined;
  if (input.voucherId) {
    [found] = await s.tx
      .select({ floatId: pettyCashVouchers.floatId, documentId: pettyCashVouchers.documentId })
      .from(pettyCashVouchers)
      .where(
        and(eq(pettyCashVouchers.orgId, s.actor.orgId), eq(pettyCashVouchers.id, input.voucherId)),
      );
  } else if (input.draftId) {
    found = await draftRow(s, input.draftId);
  }
  if (!found?.documentId) throw new NotFoundError('errors.pettycash.notFound');
  await readableFloat(s, found.floatId);
  await s.audit({
    action: 'pettycash.bill.download',
    entityType: AUDIT.voucher,
    entityId: input.voucherId ?? input.draftId!,
    metadata: { documentId: found.documentId },
  });
  return requestDownload(trustedSession(s), found.documentId, {}, deps);
}

export type ApprovalReason = 'over_limit' | 'duplicate_bill';

export type PostResult =
  | {
      status: 'posted';
      voucherId: string;
      label: string;
      flags: PettyFlag[];
      /** Set when the day's cash to this payee now passes the income-tax limit. */
      cashLimit: CashLimit | null;
    }
  | { status: 'sent_for_approval'; reasons: ApprovalReason[]; flags: PettyFlag[] }
  /** The bill looks already paid and no reason was given: nothing was changed. */
  | { status: 'needs_reason'; reasons: ApprovalReason[]; flags: PettyFlag[] };

async function sendForApproval(
  s: ScopedSession,
  float: FloatRow,
  draft: DraftRow,
  flags: PettyFlag[],
): Promise<void> {
  await s.tx
    .update(pettyCashDrafts)
    .set({ status: 'awaiting_approval', approvalFlags: flags, updatedBy: s.actor.userId })
    .where(eq(pettyCashDrafts.id, draft.id));
  const request = await submitForApproval(s, {
    entityType: VOUCHER_ENTITY,
    entityId: draft.id,
    makerId: s.actor.userId!,
    title: `Petty cash ${float.code}: payment to approve`,
    facts: {
      amountPaise: draft.amountPaise,
      legalEntityId: float.legalEntityId,
      subjectId: float.custodianPersonId,
    },
  });
  await s.tx
    .update(pettyCashDrafts)
    .set({ approvalRequestId: request.id })
    .where(eq(pettyCashDrafts.id, draft.id));
  await s.audit({
    action: 'pettycash.draft.send_for_approval',
    entityType: AUDIT.draft,
    entityId: draft.id,
    after: { amountPaise: draft.amountPaise.toString(), flags },
  });
}

/**
 * Posts a draft: the number is given now. A payment above the per-voucher limit, or whose bill
 * looks already paid, goes to approval instead and is posted once approved.
 */
export async function postDraft(
  s: ScopedSession,
  draftId: string,
  input: { duplicateReason?: string | null | undefined } = {},
): Promise<PostResult> {
  const { float, draft } = await ownDraft(s, draftId);
  if (draft.status !== 'draft' && draft.status !== 'approved') {
    throw new ConflictError(
      draft.status === 'awaiting_approval'
        ? 'errors.pettycash.awaitingApproval'
        : 'errors.pettycash.notEditable',
    );
  }
  const today = await orgToday(s);
  const payment = draft.type === 'payment';
  await assertCanPost(s, float, {
    today,
    type: draft.type as VoucherType,
    amountPaise: draft.amountPaise,
  });
  // An approver has seen an approved draft's date; any other is checked again as it is posted.
  if (draft.status === 'draft') await assertDate(s, float.id, draft.txnDate);
  const flags = payment ? await findDuplicates(s, draft) : [];
  // A bill that looks already paid goes on only with a stated reason, whatever the settings; a
  // match the approver was not shown needs one given now.
  const unseen = draft.status === 'approved' && newFlags(flags, draft.approvalFlags);
  if (flags.length > 0) {
    const reason = input.duplicateReason?.trim();
    if (reason) {
      if (reason.length < 5 || reason.length > 300) {
        throw new ValidationError('errors.pettycash.duplicateReasonLength');
      }
      await s.tx
        .update(pettyCashDrafts)
        .set({ duplicateReason: reason })
        .where(eq(pettyCashDrafts.id, draft.id));
      await s.audit({
        action: 'pettycash.draft.duplicate_reason',
        entityType: AUDIT.draft,
        entityId: draft.id,
        after: { reason },
      });
    } else if (!draft.duplicateReason || unseen) {
      return { status: 'needs_reason', reasons: ['duplicate_bill'], flags };
    }
  }
  const settings = await settingsNow(s);
  const reasons: ApprovalReason[] = [];
  if (payment && draft.amountPaise > settings.voucherLimitPaise) reasons.push('over_limit');
  if (flags.length > 0 && settings.duplicateNeedsApproval) reasons.push('duplicate_bill');

  const approved = draft.status === 'approved';
  if (approved && newFlags(flags, draft.approvalFlags)) {
    // The approver was not shown this: back to a draft, and to them again.
    await s.tx
      .update(pettyCashDrafts)
      .set({ status: 'draft' })
      .where(eq(pettyCashDrafts.id, draft.id));
    await sendForApproval(s, float, draft, flags);
    return { status: 'sent_for_approval', reasons: ['duplicate_bill'], flags };
  }
  if (!approved && reasons.length > 0) {
    await sendForApproval(s, float, draft, flags);
    return { status: 'sent_for_approval', reasons, flags };
  }

  const cashLimit = payment
    ? await cashWarning(s, {
        legalEntityId: float.legalEntityId,
        party: draft.party,
        date: draft.txnDate,
        postingDay: today,
        amountPaise: draft.amountPaise,
      })
    : null;
  const voucher = await insertVoucher(s, float, {
    type: draft.type as VoucherType,
    source: 'manual',
    party: draft.party,
    purpose: draft.purpose,
    amountPaise: draft.amountPaise,
    txnDate: draft.txnDate,
    categoryCode: draft.categoryCode,
    billNumber: draft.billNumber,
    billSha256: await billHash(s, draft.documentId),
    documentId: draft.documentId,
    projectCode: draft.projectCode,
    costCentreCode: draft.costCentreCode,
    draftId: draft.id,
    flags,
    approvedBy: approved ? draft.decidedBy : null,
  });
  await s.tx
    .update(pettyCashDrafts)
    .set({ status: 'posted', voucherId: voucher.id, updatedBy: s.actor.userId })
    .where(eq(pettyCashDrafts.id, draft.id));
  return { status: 'posted', voucherId: voucher.id, label: voucher.label, flags, cashLimit };
}

/** The income-tax warning before posting: would the day's cash to this payee pass the limit? */
export async function cashCheck(
  s: ScopedSession,
  input: { floatId: string; party: string; date: string; amountPaise: bigint },
): Promise<CashLimit | null> {
  const float = await custodianFloat(s, input.floatId);
  if (!isDate(input.date)) return null;
  return cashWarning(s, {
    ...input,
    legalEntityId: float.legalEntityId,
    postingDay: await orgToday(s),
  });
}

/** True while a voucher sits on a replenishment that has not been paid out yet. */
export async function onOpenReplenishment(s: ScopedSession, voucherId: string): Promise<boolean> {
  const rows = await s.tx
    .select({ id: pettyCashReplenishmentLines.id })
    .from(pettyCashReplenishmentLines)
    .innerJoin(
      pettyCashReplenishments,
      eq(pettyCashReplenishments.id, pettyCashReplenishmentLines.replenishmentId),
    )
    .where(
      and(
        eq(pettyCashReplenishmentLines.orgId, s.actor.orgId),
        eq(pettyCashReplenishmentLines.voucherId, voucherId),
        eq(pettyCashReplenishmentLines.live, true),
        inArray(pettyCashReplenishments.status, ['requested', 'approved']),
      ),
    );
  return rows.length > 0;
}

/**
 * A posted voucher is never edited: it is cancelled by a reversing voucher with a reason, posted
 * when a second person approves. Both stay in the book.
 */
export async function requestCancel(
  s: ScopedSession,
  voucherId: string,
  reason: string,
): Promise<{ changeId: string }> {
  const [voucher] = await s.tx
    .select()
    .from(pettyCashVouchers)
    .where(and(eq(pettyCashVouchers.orgId, s.actor.orgId), eq(pettyCashVouchers.id, voucherId)));
  if (!voucher) throw new NotFoundError('errors.pettycash.notFound');
  await readableFloat(s, voucher.floatId);
  const float = await lockFloat(s, voucher.floatId);
  if (!(await isCustodian(s, float)) && !(await mayManage(s, float))) {
    throw new NotFoundError('errors.pettycash.notFound');
  }
  if (voucher.source !== 'manual') throw new ConflictError('errors.pettycash.notCancellable');
  const why = reason.trim();
  if (why.length < 5 || why.length > 300) {
    throw new ValidationError('errors.pettycash.reasonLength');
  }
  const [reversed] = await s.tx
    .select({ id: pettyCashVouchers.id })
    .from(pettyCashVouchers)
    .where(eq(pettyCashVouchers.reversesVoucherId, voucher.id));
  if (reversed) throw new ConflictError('errors.pettycash.alreadyCancelled');
  if (await onOpenReplenishment(s, voucher.id)) {
    throw new ConflictError('errors.pettycash.onReplenishment');
  }
  const system = trustedSession(s);
  let change;
  try {
    change = await system.create(changesResource, {
      floatId: float.id,
      kind: 'cancel',
      legalEntityId: float.legalEntityId,
      custodianPersonId: float.custodianPersonId,
      voucherId: voucher.id,
      amountPaise: voucher.amountPaise,
      reason: why,
      requestedBy: s.actor.userId!,
    });
  } catch (error) {
    if (
      String((error as { cause?: unknown }).cause).includes('petty_cash_changes_open_cancel_uq')
    ) {
      throw new ConflictError('errors.pettycash.alreadyRequested');
    }
    throw error;
  }
  const request = await submitForApproval(s, {
    entityType: CANCEL_ENTITY,
    entityId: change.id,
    makerId: s.actor.userId!,
    title: `Petty cash ${float.code}: cancel a voucher`,
    facts: {
      amountPaise: voucher.amountPaise,
      legalEntityId: float.legalEntityId,
      subjectId: float.custodianPersonId,
    },
  });
  await system.tx
    .update(changesResource.table)
    .set({ approvalRequestId: request.id })
    .where(eq(changesResource.table.id, change.id));
  await s.audit({
    action: 'pettycash.voucher.cancel_requested',
    entityType: AUDIT.voucher,
    entityId: voucher.id,
    after: { reason: why },
  });
  return { changeId: change.id };
}
