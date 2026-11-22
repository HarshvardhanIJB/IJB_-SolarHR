import { and, desc, eq, inArray } from '@solarhr/db/orm';
import {
  approvalRequests,
  onboardingCases,
  onboardingEvents,
  personBankAccounts,
  personIdentifiers,
  users,
  type FormKind,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  getRequestDetail,
  hasPermission,
  NotFoundError,
  rejectRequest,
  revealPermission,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import type { DocumentDeps } from '@solarhr/core/documents';
import {
  BANK_CHANGE,
  IDENTIFIER_CHANGE,
  revealBankAccount,
  revealIdentifier,
} from '@solarhr/module-people';
import { onboardingPermissions as p } from './permissions';
import {
  addEvent,
  auditCase,
  delegated,
  PEOPLE_GRANTS,
  staffAccess,
  trustedSession,
  type CaseAccess,
} from './context';
import { caseSummaryOf, loadItems, recomputeCase, type CaseSummary, type ItemRow } from './cases';
import {
  completeItemUpload,
  itemDocumentLink,
  listItemDocuments,
  markToFollow,
  recordOriginalSeen,
  requestItemUpload,
  uploadTypeFor,
  type ItemDocument,
} from './files';
import { formLink, prepareForm, previewForm, recordPaperForm } from './forms-service';
import { formStatus, latestForm, supersedeForm } from './form-state';
import { getItem, moveItem } from './items';
import {
  readSection,
  saveSection,
  submitSection,
  isFormSection,
  isSectionKey,
  type SectionView,
} from './sections';
import { itemSummary, buildSteps, type ItemSummary, type StepSummary } from './candidate';
import { notifyQuietly, onboardingEvents as events, caseLinkForCandidate } from './notify';
import { orgsName } from './people-lookup';
import { type ItemState } from './state';
import { IncompleteError } from './items';

/*
 * The verification desk (ONB-07) and what HR does around it: decide items, send them back with a
 * reason, reopen a step or the case (ONB-14), and fill a case on the candidate's behalf. Rules that
 * hold everywhere here: whoever entered an item cannot be the one who accepts it (the person is the
 * one recorded on the item, HR's own entries included), every decision writes an audit entry, and
 * identity numbers and bank accounts are decided through the people module's approval, not around it.
 */

const REASON_MIN = 5;
const REASON_MAX = 300;

function cleanReason(reason: string | undefined | null): string {
  const text = (reason ?? '').trim();
  if (text.length < REASON_MIN || text.length > REASON_MAX)
    throw new ValidationError('errors.onboarding.reasonRequired');
  return text;
}

// ------------------------------------------------------------------------------------ the view

async function namesOf(s: ScopedSession, ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (list.length === 0) return new Map<string, string>();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export interface DeskItem extends ItemSummary {
  id: string;
  step: string;
  needsReview: boolean;
  enteredByName: string | null;
  submittedAt: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  originalRequired: boolean;
  originalSeenAt: string | null;
  /** The person who entered it is the viewer: someone else has to decide it. */
  mine: boolean;
  /** Sent, in the viewer's scope, and not entered by the viewer. */
  canDecide: boolean;
}

export interface DeskEvent {
  id: string;
  kind: string;
  itemKey: string | null;
  actorName: string | null;
  actorKind: string;
  reason: string | null;
  at: string;
}

export interface DeskCaseView {
  summary: CaseSummary;
  caseInfo: {
    id: string;
    applicationId: string;
    personId: string;
    firstJob: boolean | null;
    reopenReason: string | null;
    verifiedAt: string | null;
    verifiedByName: string | null;
    openedBy: string;
    esiApplies: boolean;
    joinsMidYear: boolean;
    gradeLabel: string;
    stateCode: string | null;
  };
  steps: StepSummary[];
  items: DeskItem[];
  events: DeskEvent[];
  can: { verify: boolean; manage: boolean; documents: boolean };
}

export async function getCaseView(s: ScopedSession, caseId: string): Promise<DeskCaseView> {
  const access = await staffAccess(s, caseId, p['onboarding.case.read']);
  const items = await loadItems(s.tx, caseId);
  const events = await s.tx
    .select()
    .from(onboardingEvents)
    .where(eq(onboardingEvents.caseId, caseId))
    .orderBy(desc(onboardingEvents.createdAt))
    .limit(150);
  const names = await namesOf(s, [
    ...items.flatMap((i) => [i.enteredBy, i.decidedBy]),
    ...events.map((e) => e.actorId),
    access.row.verifiedBy,
  ]);
  const me = s.actor.userId;
  const canVerify = hasPermission(s.actor, p['onboarding.item.verify']);
  const keyOf = new Map(items.map((i) => [i.id, i.key]));
  const facts = access.row.facts as Record<string, unknown>;
  return {
    summary: await caseSummaryOf(s, access.row),
    caseInfo: {
      id: access.row.id,
      applicationId: access.row.applicationId,
      personId: access.row.personId,
      firstJob: access.row.firstJob,
      reopenReason: access.row.reopenReason,
      verifiedAt: access.row.verifiedAt?.toISOString() ?? null,
      verifiedByName: access.row.verifiedBy ? (names.get(access.row.verifiedBy) ?? null) : null,
      openedBy: access.row.openedBy,
      esiApplies: facts.esiApplies === true,
      joinsMidYear: facts.joinsMidYear === true,
      gradeLabel: String(facts.gradeLabel ?? ''),
      stateCode: access.row.stateCode,
    },
    steps: await buildSteps(items),
    items: items.map((i) => ({
      ...itemSummary(i),
      id: i.id,
      step: i.step,
      needsReview: i.needsReview,
      enteredByName: i.enteredBy ? (names.get(i.enteredBy) ?? null) : null,
      submittedAt: i.submittedAt?.toISOString() ?? null,
      decidedByName: i.decidedBy ? (names.get(i.decidedBy) ?? null) : null,
      decidedAt: i.decidedAt?.toISOString() ?? null,
      originalRequired: i.originalRequired,
      originalSeenAt: i.originalSeenAt?.toISOString() ?? null,
      mine: i.enteredBy !== null && i.enteredBy === me,
      canDecide: canVerify && i.status === 'submitted' && i.enteredBy !== me,
    })),
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      itemKey: e.itemId ? (keyOf.get(e.itemId) ?? null) : null,
      actorName: e.actorId ? (names.get(e.actorId) ?? null) : null,
      actorKind: e.actorKind,
      reason: e.reason,
      at: e.createdAt.toISOString(),
    })),
    can: {
      verify: canVerify,
      manage: hasPermission(s.actor, p['onboarding.case.manage']),
      documents: hasPermission(s.actor, p['onboarding.document.read']),
    },
  };
}

// --------------------------------------------------------------------------- one item in detail

export interface SealedApproval {
  kind: string;
  recordId: string;
  masked: string;
  state: string;
  requestId: string | null;
  requestStatus: string | null;
  canDecide: boolean;
}

async function sealedApprovals(access: CaseAccess, key: string): Promise<SealedApproval[]> {
  const orgId = access.s.actor.orgId;
  const personId = access.row.personId;
  const rows =
    key === 'identity'
      ? (
          await access.s.tx
            .select()
            .from(personIdentifiers)
            .where(
              and(eq(personIdentifiers.orgId, orgId), eq(personIdentifiers.personId, personId)),
            )
            .orderBy(desc(personIdentifiers.createdAt))
        )
          .filter((r) => r.status === 'pending' || r.status === 'active')
          .map((r) => ({
            id: r.id,
            kind: r.kind as string,
            last4: r.valueLast4,
            status: r.status as string,
          }))
      : key === 'bank'
        ? (
            await access.s.tx
              .select()
              .from(personBankAccounts)
              .where(
                and(eq(personBankAccounts.orgId, orgId), eq(personBankAccounts.personId, personId)),
              )
              .orderBy(desc(personBankAccounts.createdAt))
          )
            .filter((r) => r.status === 'pending' || r.status === 'active')
            .map((r) => ({
              id: r.id,
              kind: 'bank_account',
              last4: r.accountLast4,
              status: r.status as string,
            }))
        : [];
  if (rows.length === 0) return [];
  const requests = await access.s.tx
    .select({
      id: approvalRequests.id,
      entityId: approvalRequests.entityId,
      status: approvalRequests.status,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, key === 'identity' ? IDENTIFIER_CHANGE : BANK_CHANGE),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const out: SealedApproval[] = [];
  for (const row of rows) {
    const request = requests.find((r) => r.entityId === row.id);
    let canDecide = false;
    if (request && request.status === 'pending') {
      try {
        canDecide = (await getRequestDetail(access.s, request.id)).can.decide;
      } catch {
        canDecide = false;
      }
    }
    out.push({
      kind: row.kind,
      recordId: row.id,
      masked: `••••${row.last4}`,
      state: row.status,
      requestId: request?.id ?? null,
      requestStatus: request?.status ?? null,
      canDecide,
    });
  }
  return out;
}

export interface DeskItemDetail {
  section: SectionView | null;
  files: ItemDocument[];
  fileType: { allowedMediaTypes: string[]; maxSizeBytes: number } | null;
  approvals: SealedApproval[];
  form: Awaited<ReturnType<typeof formStatus>> | null;
}

/** One item with the entered data (masked), its documents and, for sealed items, the pending approvals. */
export async function getItemDetail(
  s: ScopedSession,
  caseId: string,
  key: string,
): Promise<DeskItemDetail> {
  const access = await staffAccess(s, caseId, p['onboarding.case.read']);
  const item = await getItem(access, key);
  const canDocs = hasPermission(s.actor, p['onboarding.document.read']);
  const isDoc = item.kind === 'document';
  const isForm = item.kind === 'section' && isFormSection(key);
  return {
    section: item.kind === 'section' && isSectionKey(key) ? await readSection(access, key) : null,
    files:
      canDocs && (isDoc || isForm)
        ? await listItemDocuments(delegatedAccess(access, true), key).catch(() => [])
        : [],
    fileType: isDoc ? await uploadTypeFor(access, key).catch(() => null) : null,
    approvals: key === 'identity' || key === 'bank' ? await sealedApprovals(access, key) : [],
    form: isForm ? await formStatus(access, key as FormKind) : null,
  };
}

/** The same access with the viewer treated as HR for file listing (files of a form item are HR-only). */
const delegatedAccess = (access: CaseAccess, _hr: boolean): CaseAccess => ({
  ...access,
  via: 'hr',
});

// ------------------------------------------------------------------------------------ deciding

async function pendingRequests(access: CaseAccess, key: 'identity' | 'bank'): Promise<string[]> {
  return (await sealedApprovals(access, key))
    .filter((a) => a.state === 'pending' && a.requestId && a.requestStatus === 'pending')
    .map((a) => a.requestId!);
}

export interface Decision {
  decision: 'accept' | 'reject';
  reason?: string | undefined;
}

/**
 * Accepts an item or sends it back with a reason. The person who entered the item cannot decide it.
 * Identity numbers and the bank account are decided through the people module's approval: accepting
 * approves each pending change (the approval engine checks the person is an approver and not the
 * maker), sending back rejects them with the reason.
 */
export async function decideItem(
  s: ScopedSession,
  caseId: string,
  key: string,
  input: Decision,
): Promise<{ status: ItemState }> {
  const access = await staffAccess(s, caseId, p['onboarding.item.verify'], { lock: true });
  const item = await getItem(access, key, true);
  if (item.status !== 'submitted') throw new ConflictError('errors.onboarding.itemNotOpen');
  if (item.enteredBy !== null && item.enteredBy === access.userId)
    throw new AccessDeniedError('errors.onboarding.makerCannotAccept');
  const reason = input.decision === 'reject' ? cleanReason(input.reason) : null;
  if (input.decision === 'accept' && item.originalRequired && !item.originalSeenAt)
    throw new ConflictError('errors.onboarding.originalNotSeen');
  if (key === 'identity' || key === 'bank') {
    for (const requestId of await pendingRequests(access, key)) {
      if (input.decision === 'accept') await approveRequest(s, requestId, {});
      else await rejectRequest(s, requestId, { comment: reason });
    }
  }
  if (input.decision === 'reject' && item.kind === 'section' && isFormSection(key)) {
    const form = await latestForm(access, key as FormKind);
    if (form)
      await supersedeForm(access, form, 'Sent back by HR: the form is made and signed again.');
  }
  const status = await moveItem(access, item, { action: input.decision, reason });
  if (input.decision === 'reject') {
    await notifyQuietly(
      trustedSession(s),
      events.returned,
      [access.row.candidateUserId],
      { companyName: await orgsName(s.tx, s.actor.orgId) },
      caseLinkForCandidate(),
    );
  }
  return { status };
}

/** HR records that they have seen the original of a document. */
export async function markOriginalSeen(s: ScopedSession, caseId: string, key: string) {
  const access = await staffAccess(s, caseId, p['onboarding.item.verify'], { lock: true });
  await recordOriginalSeen(access, key);
}

// -------------------------------------------------------------------------------- re-trigger

/**
 * Sends items back to the candidate with a reason (ONB-14): one item, every item of a step, or the
 * whole case (items the candidate has not touched are left alone). The candidate is told. A pending
 * approval of identity or bank values is rejected with the reason, so nothing stays waiting.
 */
export async function reopen(
  s: ScopedSession,
  caseId: string,
  input: { scope: 'item' | 'step' | 'case'; key?: string; reason: string },
): Promise<{ reopened: string[] }> {
  const access = await staffAccess(s, caseId, p['onboarding.case.manage'], { lock: true });
  const reason = cleanReason(input.reason);
  const items = await loadItems(s.tx, caseId);
  let targets: ItemRow[];
  if (input.scope === 'item') targets = items.filter((i) => i.key === input.key);
  else if (input.scope === 'step') targets = items.filter((i) => i.step === input.key);
  else targets = items;
  if (targets.length === 0) throw new NotFoundError();
  const done: string[] = [];
  for (const target of targets) {
    if (target.status === 'not_started' || target.status === 'rejected') continue;
    const locked = await getItem(access, target.key, true);
    if (locked.status === 'submitted' && (target.key === 'identity' || target.key === 'bank')) {
      for (const requestId of await pendingRequests(access, target.key as 'identity' | 'bank')) {
        await rejectRequest(s, requestId, { comment: reason });
      }
    }
    if (locked.kind === 'section' && isFormSection(locked.key)) {
      const form = await latestForm(access, locked.key as FormKind);
      if (form) await supersedeForm(access, form, 'Reopened by HR.');
    }
    await moveItem(access, locked, { action: 'reopen', reason, quiet: true });
    done.push(target.key);
  }
  if (done.length === 0) throw new ConflictError('errors.onboarding.nothingToReopen');
  await s.tx
    .update(onboardingCases)
    .set({ reopenReason: reason, updatedBy: access.userId })
    .where(eq(onboardingCases.id, caseId));
  await addEvent(s, {
    caseId,
    kind: `reopened_${input.scope}`,
    reason,
    detail: { keys: done },
  });
  await auditCase(s, caseId, 'onboarding.case.reopen', {
    scope: input.scope,
    key: input.key ?? null,
    items: done.length,
  });
  await recomputeCase(s, caseId);
  await notifyQuietly(
    trustedSession(s),
    events.reopened,
    [access.row.candidateUserId],
    { companyName: await orgsName(s.tx, s.actor.orgId) },
    caseLinkForCandidate(),
  );
  return { reopened: done };
}

// ---------------------------------------------------------------------------- assisted mode

/*
 * HR fills a case on the candidate's behalf. The same sections are written, through the same people
 * services, under HR's own name: the item records HR as the one who entered it and that it was HR on
 * the candidate's behalf, so a different person has to accept it. Declarations are still signed by
 * the candidate; where that is not possible HR files the form signed on paper (`recordPaperForm`).
 */

const manage = (s: ScopedSession, caseId: string, lock = true) =>
  staffAccess(s, caseId, p['onboarding.case.manage'], { lock });

export async function assistedSave(s: ScopedSession, caseId: string, key: string, input: unknown) {
  const access = await manage(s, caseId);
  await saveSection(access, key, input);
  await auditCase(s, caseId, 'onboarding.case.assisted_save', { key });
  return { status: (await getItem(access, key)).status };
}

export async function assistedSubmit(s: ScopedSession, caseId: string, key: string) {
  const access = await manage(s, caseId);
  const item = await getItem(access, key);
  if (item.kind === 'document') {
    const files = await listItemDocuments(access, key);
    if (files.length === 0) throw new IncompleteError(['noFile']);
    return {
      status: await moveItem(access, await getItem(access, key, true), {
        action: 'submit',
        forceReview: true,
      }),
    };
  }
  if (!isSectionKey(key)) throw new NotFoundError();
  return { status: await submitSection(access, key) };
}

export async function assistedRequestUpload(
  s: ScopedSession,
  caseId: string,
  key: string,
  input: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) {
  return requestItemUpload(await manage(s, caseId), key, input, deps);
}

export async function assistedCompleteUpload(
  s: ScopedSession,
  caseId: string,
  key: string,
  intentId: string,
  deps: DocumentDeps = {},
) {
  const access = await manage(s, caseId);
  const result = await completeItemUpload(access, key, intentId, deps);
  await auditCase(s, caseId, 'onboarding.case.assisted_upload', { key });
  return result;
}

export async function assistedToFollow(s: ScopedSession, caseId: string, key: string) {
  return markToFollow(await manage(s, caseId), key);
}

export async function assistedPrepareForm(s: ScopedSession, caseId: string, kind: FormKind) {
  return prepareForm(await manage(s, caseId), kind);
}

export async function assistedRecordPaperForm(s: ScopedSession, caseId: string, kind: FormKind) {
  return recordPaperForm(await manage(s, caseId), kind);
}

/** The data type and limits for an upload by HR on the candidate's behalf (documents and paper forms). */
export async function assistedUploadType(s: ScopedSession, caseId: string, key: string) {
  return uploadTypeFor(await manage(s, caseId, false), key);
}

export const previewCaseForm = async (s: ScopedSession, caseId: string, kind: FormKind) =>
  previewForm(await staffAccess(s, caseId, p['onboarding.case.read']), kind);

// ---------------------------------------------------------------------------- files and reveals

export async function deskDocumentLink(
  s: ScopedSession,
  caseId: string,
  key: string,
  documentId: string,
  deps: DocumentDeps = {},
) {
  const access = await staffAccess(s, caseId, p['onboarding.document.read']);
  return itemDocumentLink(
    isFormSection(key) ? { ...access, via: 'hr' } : access,
    key,
    documentId,
    deps,
  );
}

export async function deskFormLink(
  s: ScopedSession,
  caseId: string,
  kind: FormKind,
  deps: DocumentDeps = {},
) {
  const access = await staffAccess(s, caseId, p['onboarding.document.read']);
  return formLink(access, kind, deps);
}

/**
 * The full number of an identifier or bank account, with a reason, for the person comparing it with
 * the document. It runs through the people module's reveal (the audit row is written first), under
 * the viewer's own reveal permission: they must already hold `sensitive.<kind>.reveal`, and the case
 * scope was checked here.
 */
export async function revealSealed(
  s: ScopedSession,
  caseId: string,
  input: { recordId: string; reason: string },
): Promise<{ value: string }> {
  const access = await staffAccess(s, caseId, p['onboarding.item.verify']);
  const reason = cleanReason(input.reason);
  const kinds = ['aadhaar', 'pan', 'uan', 'esic', 'bank_account'] as const;
  const held = kinds.filter((k) => hasPermission(s.actor, revealPermission(k)));
  if (held.length === 0) throw new AccessDeniedError();
  const session = delegated(s, [...PEOPLE_GRANTS, ...held.map((k) => revealPermission(k))]);
  const personId = access.row.personId;
  const [identifier] = await s.tx
    .select({ id: personIdentifiers.id })
    .from(personIdentifiers)
    .where(and(eq(personIdentifiers.personId, personId), eq(personIdentifiers.id, input.recordId)));
  if (identifier)
    return { value: await revealIdentifier(session, personId, input.recordId, reason) };
  const [bank] = await s.tx
    .select({ id: personBankAccounts.id })
    .from(personBankAccounts)
    .where(
      and(eq(personBankAccounts.personId, personId), eq(personBankAccounts.id, input.recordId)),
    );
  if (!bank) throw new NotFoundError();
  return { value: await revealBankAccount(session, personId, input.recordId, reason) };
}
