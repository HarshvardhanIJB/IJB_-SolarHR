import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  documentConsents,
  people,
  personBankAccounts,
  personIdentifiers,
} from '@solarhr/db';
import {
  AccessDeniedError,
  blindIndexOf,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  maskSensitive,
  NotFoundError,
  sealSensitive,
  submitForApproval,
  ValidationError,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { getDocumentTypeByKey, hasConsent } from '@solarhr/core/documents';
import {
  BANK_CHANGE,
  IDENTIFIER_CHANGE,
  PERSON_AUDIT,
  peoplePermissions as p,
} from './permissions';
import {
  accessTo,
  personCondition,
  requireFullPerson,
  type PersonAccess,
  type RevealKind,
} from './scope';
import { loadSummaries } from './summary';
import { bankInput, dayBefore, isoDate, parseInput, type BankInput } from './validation';
import { settleChangeRequest } from './settle';

/*
 * Statutory identifiers and bank accounts (PPL-02). The number is stored only as the sealed triple
 * from `sealSensitive` (encrypted envelope, keyed blind index, last four). It is shown masked; the
 * full value comes back only from a reveal that names a reason and writes an audit row. A change is
 * a `pending` row and an approval request: the person who entered it cannot approve it (the
 * engine refuses the maker), and only the approved value becomes current, the previous one being
 * closed the day before.
 *
 * Nothing here logs, audits or notifies a value; audit rows carry the kind, row id and dates.
 */

export const identifierKinds = ['aadhaar', 'pan', 'uan', 'esic'] as const;
export type IdentifierKind = (typeof identifierKinds)[number];

const IDENTIFIER_PURPOSE = 'person_identifiers.value';
const BANK_PURPOSE = 'person_bank_accounts.account';
/** Aadhaar numbers are collected under the consent recorded for this document type. */
export const AADHAAR_CONSENT_TYPE = 'identity_proof';

export type ChangeStatus = 'pending' | 'active' | 'superseded' | 'rejected' | 'withdrawn';

export interface IdentifierView {
  id: string;
  kind: IdentifierKind;
  masked: string;
  status: ChangeStatus;
  effectiveFrom: string;
  effectiveTo: string | null;
  requestedBy: string | null;
  createdAt: string;
  decidedAt: string | null;
  /** The approval request deciding a pending change (for the approval panel). */
  approvalRequestId: string | null;
}

export interface BankAccountView {
  id: string;
  accountHolderName: string;
  bankName: string;
  branch: string | null;
  ifsc: string;
  micr: string | null;
  accountType: string;
  masked: string;
  status: ChangeStatus;
  effectiveFrom: string;
  effectiveTo: string | null;
  requestedBy: string | null;
  createdAt: string;
  decidedAt: string | null;
  approvalRequestId: string | null;
}

async function approvalIds(
  s: ScopedSession,
  entityType: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, entityType),
        inArray(approvalRequests.entityId, [...ids]),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  return new Map(rows.map((row) => [row.entityId, row.id]));
}

async function personFacts(s: ScopedSession, personId: string) {
  const [summary] = await loadSummaries(
    s,
    and(sql`${people.orgId} = ${s.actor.orgId}::uuid`, sql`${people.id} = ${personId}::uuid`)!,
    { ids: [personId] },
  );
  return summary;
}

/** Approval titles must carry no identifier: the person's name and the kind of change only. */
async function submitChange(
  s: ScopedSession,
  input: { entityType: string; entityId: string; personId: string; verb: string },
) {
  const summary = await personFacts(s, input.personId);
  const facts = {
    subjectId: input.personId,
    ...(summary?.legalEntityId ? { legalEntityId: summary.legalEntityId } : {}),
    ...(summary?.departmentId ? { departmentId: summary.departmentId } : {}),
  };
  const name = summary?.fullName ?? '';
  const submit = (title: string) =>
    submitForApproval(s, {
      entityType: input.entityType,
      entityId: input.entityId,
      makerId: s.actor.userId!,
      title: title.slice(0, 200),
      facts,
    });
  try {
    return await submit(`${input.verb}: ${name}`);
  } catch (error) {
    // A name that looks like a number is refused by the approval guard: send the verb alone.
    if (
      error instanceof ValidationError &&
      error.code === 'errors.notifications.sensitiveContent'
    ) {
      return submit(input.verb);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Statutory identifiers

function identifierView(
  row: typeof personIdentifiers.$inferSelect,
  approvals: Map<string, string>,
): IdentifierView {
  return {
    id: row.id,
    kind: row.kind,
    masked: maskSensitive(row.kind, row.valueLast4),
    status: row.status,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    requestedBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    approvalRequestId: approvals.get(row.id) ?? null,
  };
}

export interface IdentifiersOverview {
  /** One entry per kind, newest first: the value in force, a pending change, and earlier values. */
  kinds: Record<
    IdentifierKind,
    { current: IdentifierView | null; pending: IdentifierView | null; history: IdentifierView[] }
  >;
  /** Whether a consent for collecting Aadhaar is on record. */
  aadhaarConsent: boolean;
  canManage: boolean;
  canReveal: PersonAccess['reveal'];
}

function requireIdentifierAccess(access: PersonAccess): void {
  if (!access.identifiers) throw new AccessDeniedError();
}

/** Masked identifiers of one person with their history. Needs `people.identifier.read`. */
export async function listIdentifiers(
  s: ScopedSession,
  personId: string,
): Promise<IdentifiersOverview> {
  const { access } = await requireFullPerson(s, personId);
  requireIdentifierAccess(access);
  const rows = await s.tx
    .select()
    .from(personIdentifiers)
    .where(
      and(eq(personIdentifiers.orgId, s.actor.orgId), eq(personIdentifiers.personId, personId)),
    )
    .orderBy(desc(personIdentifiers.effectiveFrom), desc(personIdentifiers.createdAt));
  const approvals = await approvalIds(
    s,
    IDENTIFIER_CHANGE,
    rows.map((row) => row.id),
  );
  const kinds = {} as IdentifiersOverview['kinds'];
  for (const kind of identifierKinds) {
    const mine = rows
      .filter((row) => row.kind === kind)
      .map((row) => identifierView(row, approvals));
    kinds[kind] = {
      current: mine.find((row) => row.status === 'active') ?? null,
      pending: mine.find((row) => row.status === 'pending') ?? null,
      history: mine.filter((row) => row.status !== 'active' && row.status !== 'pending'),
    };
  }
  return {
    kinds,
    aadhaarConsent: await aadhaarConsentOnRecord(s, personId),
    canManage: access.manageIdentifiers,
    canReveal: access.reveal,
  };
}

async function aadhaarConsentOnRecord(s: ScopedSession, personId: string): Promise<boolean> {
  const type = await getDocumentTypeByKey(s, AADHAAR_CONSENT_TYPE);
  return hasConsent(s, personId, type);
}

/** The consent id an Aadhaar number is collected under; refuses when there is none. */
async function requireAadhaarConsent(s: ScopedSession, personId: string): Promise<string> {
  const type = await getDocumentTypeByKey(s, AADHAAR_CONSENT_TYPE);
  if (!(await hasConsent(s, personId, type)))
    throw new ValidationError('errors.people.aadhaarConsent');
  const [consent] = await s.tx
    .select({ id: documentConsents.id })
    .from(documentConsents)
    .where(
      and(
        eq(documentConsents.orgId, s.actor.orgId),
        eq(documentConsents.subjectUserId, personId),
        eq(documentConsents.documentTypeId, type.id),
        sql`${documentConsents.withdrawnAt} is null`,
      ),
    )
    .orderBy(desc(documentConsents.acceptedAt))
    .limit(1);
  return consent!.id;
}

export interface ProposeIdentifierInput {
  kind: IdentifierKind;
  /** The number as typed; validated, sealed and never stored in clear. */
  value: string;
  effectiveFrom: string;
}

/**
 * Proposes a new Aadhaar, PAN, UAN or ESIC number for a person. The value is validated (Aadhaar
 * checksum, PAN pattern, UAN and ESIC length), checked for duplicates through the blind index and
 * sealed; it stays `pending` until approved. Aadhaar needs a consent on record.
 */
export async function proposeIdentifier(
  s: ScopedSession,
  personId: string,
  input: ProposeIdentifierInput,
): Promise<{ id: string; approvalRequestId: string }> {
  const { access } = await requireFullPerson(s, personId);
  if (!access.manageIdentifiers) throw new AccessDeniedError();
  if (!identifierKinds.includes(input.kind)) throw new ValidationError('errors.people.invalid');
  const effectiveFrom = parseInput(isoDate, input.effectiveFrom);
  const cipher = getFieldCipher();
  const sealed = await sealSensitive(cipher, {
    orgId: s.actor.orgId,
    kind: input.kind,
    purpose: IDENTIFIER_PURPOSE,
    value: input.value,
  });
  const consentId = input.kind === 'aadhaar' ? await requireAadhaarConsent(s, personId) : null;

  const holders = await s.tx
    .select({
      id: personIdentifiers.id,
      personId: personIdentifiers.personId,
      status: personIdentifiers.status,
    })
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.orgId, s.actor.orgId),
        eq(personIdentifiers.kind, input.kind),
        eq(personIdentifiers.valueBidx, sealed.bidx),
        inArray(personIdentifiers.status, ['pending', 'active']),
      ),
    );
  if (holders.some((row) => row.personId !== personId)) {
    throw new ConflictError('errors.people.duplicateIdentifier');
  }
  if (holders.some((row) => row.status === 'active'))
    throw new ValidationError('errors.people.sameValue');
  const [open] = await s.tx
    .select({ id: personIdentifiers.id })
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.orgId, s.actor.orgId),
        eq(personIdentifiers.personId, personId),
        eq(personIdentifiers.kind, input.kind),
        eq(personIdentifiers.status, 'pending'),
      ),
    );
  if (open) throw new ConflictError('errors.people.changePending');

  const [row] = await s.tx
    .insert(personIdentifiers)
    .values({
      orgId: s.actor.orgId,
      personId,
      kind: input.kind,
      valueEnc: sealed.enc,
      valueBidx: sealed.bidx,
      valueLast4: sealed.last4,
      status: 'pending',
      effectiveFrom,
      consentId,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: personIdentifiers.id });
  await s.audit({
    action: 'people.identifier.propose',
    entityType: PERSON_AUDIT,
    entityId: personId,
    metadata: { kind: input.kind, recordId: row!.id, effectiveFrom },
  });
  const approval = await submitChange(s, {
    entityType: IDENTIFIER_CHANGE,
    entityId: row!.id,
    personId,
    verb: `Update ${input.kind.toUpperCase()}`,
  });
  return { id: row!.id, approvalRequestId: approval.id };
}

/** Is this value already on file (pending or in force)? Compares blind indexes; decrypts nothing. */
export async function findIdentifierHolders(
  s: ScopedSession,
  kind: IdentifierKind,
  value: string,
): Promise<string[]> {
  const condition = await personCondition(s, p['people.identifier.read']);
  const bidx = blindIndexOf(getFieldCipher(), { orgId: s.actor.orgId, kind, value });
  const rows = await s.tx
    .select({ personId: personIdentifiers.personId })
    .from(personIdentifiers)
    .innerJoin(people, eq(people.id, personIdentifiers.personId))
    .where(
      and(
        eq(personIdentifiers.orgId, s.actor.orgId),
        eq(personIdentifiers.kind, kind),
        eq(personIdentifiers.valueBidx, bidx),
        inArray(personIdentifiers.status, ['pending', 'active']),
        condition,
      ),
    );
  return rows.map((row) => row.personId);
}

// ---------------------------------------------------------------------------------------------
// Bank accounts

function bankView(
  row: typeof personBankAccounts.$inferSelect,
  approvals: Map<string, string>,
): BankAccountView {
  return {
    id: row.id,
    accountHolderName: row.accountHolderName,
    bankName: row.bankName,
    branch: row.branch,
    ifsc: row.ifsc,
    micr: row.micr,
    accountType: row.accountType,
    masked: maskSensitive('bank_account', row.accountLast4),
    status: row.status,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    requestedBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    approvalRequestId: approvals.get(row.id) ?? null,
  };
}

export interface BankOverview {
  current: BankAccountView | null;
  pending: BankAccountView | null;
  history: BankAccountView[];
  canManage: boolean;
  canReveal: boolean;
}

/** Masked bank accounts of one person with their history. Needs `people.bank.read`. */
export async function listBankAccounts(s: ScopedSession, personId: string): Promise<BankOverview> {
  const { access } = await requireFullPerson(s, personId);
  if (!access.bank) throw new AccessDeniedError();
  const rows = await s.tx
    .select()
    .from(personBankAccounts)
    .where(
      and(eq(personBankAccounts.orgId, s.actor.orgId), eq(personBankAccounts.personId, personId)),
    )
    .orderBy(desc(personBankAccounts.effectiveFrom), desc(personBankAccounts.createdAt));
  const approvals = await approvalIds(
    s,
    BANK_CHANGE,
    rows.map((row) => row.id),
  );
  const views = rows.map((row) => bankView(row, approvals));
  return {
    current: views.find((row) => row.status === 'active') ?? null,
    pending: views.find((row) => row.status === 'pending') ?? null,
    history: views.filter((row) => row.status !== 'active' && row.status !== 'pending'),
    canManage: access.manageBank,
    canReveal: access.reveal.bank_account,
  };
}

/** Proposes a salary bank account for a person; pending until a second person approves it. */
export async function proposeBankAccount(
  s: ScopedSession,
  personId: string,
  input: unknown,
): Promise<{ id: string; approvalRequestId: string }> {
  const { access } = await requireFullPerson(s, personId);
  if (!access.manageBank) throw new AccessDeniedError();
  const data: BankInput = parseInput(bankInput, input);
  const sealed = await sealSensitive(getFieldCipher(), {
    orgId: s.actor.orgId,
    kind: 'bank_account',
    purpose: BANK_PURPOSE,
    value: data.accountNumber,
  });
  const sameNumber = await s.tx
    .select({
      id: personBankAccounts.id,
      personId: personBankAccounts.personId,
      status: personBankAccounts.status,
      ifsc: personBankAccounts.ifsc,
    })
    .from(personBankAccounts)
    .where(
      and(
        eq(personBankAccounts.orgId, s.actor.orgId),
        eq(personBankAccounts.accountBidx, sealed.bidx),
        inArray(personBankAccounts.status, ['pending', 'active']),
      ),
    );
  // The same number at the same bank (first four letters of the IFSC) on someone else's record.
  const bankCode = data.ifsc.slice(0, 4);
  if (sameNumber.some((row) => row.personId !== personId && row.ifsc.startsWith(bankCode))) {
    throw new ConflictError('errors.people.duplicateBankAccount');
  }
  if (
    sameNumber.some(
      (row) => row.personId === personId && row.status === 'active' && row.ifsc === data.ifsc,
    )
  ) {
    throw new ValidationError('errors.people.sameValue');
  }
  const [open] = await s.tx
    .select({ id: personBankAccounts.id })
    .from(personBankAccounts)
    .where(
      and(
        eq(personBankAccounts.orgId, s.actor.orgId),
        eq(personBankAccounts.personId, personId),
        eq(personBankAccounts.status, 'pending'),
      ),
    );
  if (open) throw new ConflictError('errors.people.changePending');
  const [row] = await s.tx
    .insert(personBankAccounts)
    .values({
      orgId: s.actor.orgId,
      personId,
      accountHolderName: data.accountHolderName,
      bankName: data.bankName,
      branch: data.branch ?? null,
      ifsc: data.ifsc,
      micr: data.micr ?? null,
      accountType: data.accountType,
      accountEnc: sealed.enc,
      accountBidx: sealed.bidx,
      accountLast4: sealed.last4,
      status: 'pending',
      effectiveFrom: data.effectiveFrom,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: personBankAccounts.id });
  await s.audit({
    action: 'people.bank.propose',
    entityType: PERSON_AUDIT,
    entityId: personId,
    metadata: { recordId: row!.id, effectiveFrom: data.effectiveFrom },
  });
  const approval = await submitChange(s, {
    entityType: BANK_CHANGE,
    entityId: row!.id,
    personId,
    verb: 'Update bank account',
  });
  return { id: row!.id, approvalRequestId: approval.id };
}

// ---------------------------------------------------------------------------------------------
// Reveal

function cleanReason(reason: string | undefined): string {
  const text = (reason ?? '').trim();
  if (text.length < 5 || text.length > 200)
    throw new ValidationError('errors.people.reasonRequired');
  return text;
}

async function reveal(
  s: ScopedSession,
  personId: string,
  kind: RevealKind,
  recordId: string,
  reason: string | undefined,
  load: (access: PersonAccess) => Promise<string | null>,
): Promise<string> {
  const text = cleanReason(reason);
  const access = await accessTo(s, personId);
  if (access.level !== 'full') throw new NotFoundError();
  if (!access.reveal[kind]) throw new AccessDeniedError();
  const envelope = await load(access);
  if (envelope === null) throw new NotFoundError();
  // The audit row is written first, in the same transaction: a reveal without a record cannot happen.
  await s.audit({
    action: 'reveal',
    entityType: PERSON_AUDIT,
    entityId: personId,
    metadata: {
      field: kind === 'bank_account' ? 'accountNumber' : 'value',
      kind,
      recordId,
      reason: text,
    },
  });
  return getFieldCipher().decrypt(envelope, {
    orgId: s.actor.orgId,
    purpose: kind === 'bank_account' ? BANK_PURPOSE : IDENTIFIER_PURPOSE,
  });
}

/**
 * The full identifier, for a user holding `sensitive.<kind>.reveal` in a scope covering the person
 * (and `people.identifier.read`). A reason is required; each reveal writes an audit row.
 */
export async function revealIdentifier(
  s: ScopedSession,
  personId: string,
  identifierId: string,
  reason: string,
): Promise<string> {
  const [row] = await s.tx
    .select({ kind: personIdentifiers.kind, enc: personIdentifiers.valueEnc })
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.orgId, s.actor.orgId),
        eq(personIdentifiers.personId, personId),
        eq(personIdentifiers.id, identifierId),
      ),
    );
  if (!row) throw new NotFoundError();
  return reveal(s, personId, row.kind, identifierId, reason, async (access) => {
    requireIdentifierAccess(access);
    return row.enc;
  });
}

/** The full bank account number (`sensitive.bank_account.reveal`), with a reason, audited. */
export async function revealBankAccount(
  s: ScopedSession,
  personId: string,
  accountId: string,
  reason: string,
): Promise<string> {
  const [row] = await s.tx
    .select({ enc: personBankAccounts.accountEnc })
    .from(personBankAccounts)
    .where(
      and(
        eq(personBankAccounts.orgId, s.actor.orgId),
        eq(personBankAccounts.personId, personId),
        eq(personBankAccounts.id, accountId),
      ),
    );
  if (!row) throw new NotFoundError();
  return reveal(s, personId, 'bank_account', accountId, reason, async (access) => {
    if (!access.bank) throw new AccessDeniedError();
    return row.enc;
  });
}

// ---------------------------------------------------------------------------------------------
// Approval outcomes

async function closeCurrent<T extends typeof personIdentifiers | typeof personBankAccounts>(
  tx: ScopedSession['tx'],
  table: T,
  where: ReturnType<typeof and>,
  newFrom: string,
  by: string | null,
) {
  const rows = await tx
    .select({ id: table.id, effectiveFrom: table.effectiveFrom })
    .from(table as typeof personIdentifiers)
    .where(where);
  for (const row of rows) {
    const closeOn = dayBefore(newFrom);
    await tx
      .update(table as typeof personIdentifiers)
      .set({
        status: 'superseded',
        effectiveTo: closeOn < row.effectiveFrom ? row.effectiveFrom : closeOn,
        updatedBy: by,
      })
      .where(eq((table as typeof personIdentifiers).id, row.id));
  }
}

async function onIdentifierApproved({ session, trusted, request }: ApprovalOutcomeContext) {
  const tx = trusted.tx;
  const [row] = await tx
    .select()
    .from(personIdentifiers)
    .where(
      and(eq(personIdentifiers.orgId, request.orgId), eq(personIdentifiers.id, request.entityId)),
    )
    .for('update');
  if (!row || row.status !== 'pending') throw new ConflictError('errors.people.notPending');
  await closeCurrent(
    tx,
    personIdentifiers,
    and(
      eq(personIdentifiers.orgId, row.orgId),
      eq(personIdentifiers.personId, row.personId),
      eq(personIdentifiers.kind, row.kind),
      eq(personIdentifiers.status, 'active'),
    ),
    row.effectiveFrom,
    session.actor.userId,
  );
  await tx
    .update(personIdentifiers)
    .set({ status: 'active', decidedAt: new Date(), updatedBy: session.actor.userId })
    .where(eq(personIdentifiers.id, row.id));
  await session.audit({
    action: 'people.identifier.activate',
    entityType: PERSON_AUDIT,
    entityId: row.personId,
    metadata: { kind: row.kind, recordId: row.id, requestId: request.id },
  });
}

async function identifierApproved(context: ApprovalOutcomeContext) {
  await onIdentifierApproved(context);
  await settleChangeRequest(context, { sealedRecordId: context.request.entityId }, 'approved');
}

async function settleIdentifier(context: ApprovalOutcomeContext, status: 'rejected' | 'withdrawn') {
  const { session, trusted, request } = context;
  await settleChangeRequest(context, { sealedRecordId: request.entityId }, status);
  const [row] = await trusted.tx
    .update(personIdentifiers)
    .set({ status, decidedAt: new Date(), updatedBy: session.actor.userId })
    .where(
      and(
        eq(personIdentifiers.orgId, request.orgId),
        eq(personIdentifiers.id, request.entityId),
        eq(personIdentifiers.status, 'pending'),
      ),
    )
    .returning({ personId: personIdentifiers.personId, kind: personIdentifiers.kind });
  if (row) {
    await session.audit({
      action: `people.identifier.${status}`,
      entityType: PERSON_AUDIT,
      entityId: row.personId,
      metadata: { kind: row.kind, recordId: request.entityId, requestId: request.id },
    });
  }
}

async function onBankApproved({ session, trusted, request }: ApprovalOutcomeContext) {
  const tx = trusted.tx;
  const [row] = await tx
    .select()
    .from(personBankAccounts)
    .where(
      and(eq(personBankAccounts.orgId, request.orgId), eq(personBankAccounts.id, request.entityId)),
    )
    .for('update');
  if (!row || row.status !== 'pending') throw new ConflictError('errors.people.notPending');
  await closeCurrent(
    tx,
    personBankAccounts,
    and(
      eq(personBankAccounts.orgId, row.orgId),
      eq(personBankAccounts.personId, row.personId),
      eq(personBankAccounts.status, 'active'),
    ),
    row.effectiveFrom,
    session.actor.userId,
  );
  await tx
    .update(personBankAccounts)
    .set({ status: 'active', decidedAt: new Date(), updatedBy: session.actor.userId })
    .where(eq(personBankAccounts.id, row.id));
  await session.audit({
    action: 'people.bank.activate',
    entityType: PERSON_AUDIT,
    entityId: row.personId,
    metadata: { recordId: row.id, requestId: request.id },
  });
}

async function bankApproved(context: ApprovalOutcomeContext) {
  await onBankApproved(context);
  await settleChangeRequest(context, { sealedRecordId: context.request.entityId }, 'approved');
}

async function settleBank(context: ApprovalOutcomeContext, status: 'rejected' | 'withdrawn') {
  const { session, trusted, request } = context;
  await settleChangeRequest(context, { sealedRecordId: request.entityId }, status);
  const [row] = await trusted.tx
    .update(personBankAccounts)
    .set({ status, decidedAt: new Date(), updatedBy: session.actor.userId })
    .where(
      and(
        eq(personBankAccounts.orgId, request.orgId),
        eq(personBankAccounts.id, request.entityId),
        eq(personBankAccounts.status, 'pending'),
      ),
    )
    .returning({ personId: personBankAccounts.personId });
  if (row) {
    await session.audit({
      action: `people.bank.${status}`,
      entityType: PERSON_AUDIT,
      entityId: row.personId,
      metadata: { recordId: request.entityId, requestId: request.id },
    });
  }
}

let registered = false;
/** Declares the two approval entities (idempotent). */
export function registerSealedApprovals(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: IDENTIFIER_CHANGE,
    subject: 'person',
    readPermission: p['people.identifier.read'],
    onApproved: identifierApproved,
    onRejected: (context) => settleIdentifier(context, 'rejected'),
    onWithdrawn: (context) => settleIdentifier(context, 'withdrawn'),
    // A sent-back change stays pending: the maker corrects the request and resubmits it.
    onSentBack: (context) =>
      settleChangeRequest(context, { sealedRecordId: context.request.entityId }, 'sent_back'),
  });
  defineApprovalEntity({
    entityType: BANK_CHANGE,
    subject: 'person',
    readPermission: p['people.bank.read'],
    onApproved: bankApproved,
    onRejected: (context) => settleBank(context, 'rejected'),
    onWithdrawn: (context) => settleBank(context, 'withdrawn'),
    onSentBack: (context) =>
      settleChangeRequest(context, { sealedRecordId: context.request.entityId }, 'sent_back'),
  });
}
