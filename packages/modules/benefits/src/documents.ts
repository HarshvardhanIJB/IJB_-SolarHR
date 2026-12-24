import { and, eq, isNull } from '@solarhr/db/orm';
import {
  benefitCards,
  benefitMembers,
  documentUploadIntents,
  documents as documentsTable,
} from '@solarhr/db';
import {
  NotFoundError,
  ScopedSession,
  ValidationError,
  getFieldCipher,
  hasPermission,
  type Grant,
} from '@solarhr/core';
import {
  completeUpload,
  registerDocumentOwner,
  requestDownload,
  requestOwnedUpload,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { AUDIT, CARD_OWNER, DOCUMENT_TYPES, PROOF_OWNER } from './constants';
import {
  findOwnPerson,
  orgToday,
  personFacts,
  requirePermission,
  subjectPerson,
  visiblePeople,
} from './context';
import { benefitPermissions as p } from './permissions';

/*
 * Proofs and e-cards are documents of the core store, of two types whose `readPermission` is
 * `benefits.document.read` (the person themself and the benefits administrator): no other document
 * reader sees them. The owner, subject and scope are set here, never taken from the client.
 */

export interface UploadInput {
  fileName: string;
  mediaType: string;
  sizeBytes: number;
}

/**
 * The caller with the right to file and open documents about themselves, whatever else their role
 * holds (a director or payroll login has no upload right of its own). Self scope only, so it adds
 * nothing about anyone else; the types' `benefits.document.read` still applies.
 */
function ownPapers(s: ScopedSession): ScopedSession {
  if (!hasPermission(s.actor, p['benefits.self.manage'])) return s;
  const grants = ['documents.document.read', 'documents.document.upload'].map(
    (permission): Grant => ({
      permission,
      scopeType: 'self',
      scopeRef: null,
      departmentIds: [],
      roleKey: 'benefits',
    }),
  );
  return new ScopedSession(
    s.tx,
    { ...s.actor, grants: [...s.actor.grants, ...grants] },
    getFieldCipher(),
  );
}

async function scopeOf(s: ScopedSession, personId: string) {
  const facts = await personFacts(s, personId, await orgToday(s.tx, s.actor.orgId));
  return {
    legalEntityId: facts?.legalEntityId ?? null,
    departmentId: facts?.departmentId ?? null,
    subjectUserId: personId,
  };
}

/** Both owners decide who may attach: the person (proofs only) or the benefits administrator. */
export function registerBenefitDocumentOwners(): void {
  registerDocumentOwner(PROOF_OWNER, async (s, personId) => {
    const mine = await findOwnPerson(s);
    const own = mine === personId && hasPermission(s.actor, p['benefits.self.manage']);
    if (!own && !(await visiblePeople(s, [personId], p['benefits.enrolment.manage'])).has(personId))
      return null;
    return scopeOf(s, personId);
  });
  registerDocumentOwner(CARD_OWNER, async (s, memberId) => {
    const [member] = await s.tx
      .select({ personId: benefitMembers.personId })
      .from(benefitMembers)
      .where(and(eq(benefitMembers.orgId, s.actor.orgId), eq(benefitMembers.id, memberId)));
    if (!member) return null;
    const ids = [member.personId];
    if (!(await visiblePeople(s, ids, p['benefits.enrolment.manage'])).size) return null;
    return scopeOf(s, member.personId);
  });
}

async function intentOwner(s: ScopedSession, intentId: string) {
  const [intent] = await s.tx
    .select({
      ownerType: documentUploadIntents.ownerEntityType,
      ownerId: documentUploadIntents.ownerEntityId,
    })
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (!intent) throw new NotFoundError();
  return intent;
}

export async function requestProofUpload(
  s: ScopedSession,
  input: UploadInput & { personId?: string | undefined },
  deps: DocumentDeps = {},
) {
  const personId = await subjectPerson(s, input.personId, p['benefits.enrolment.manage']);
  return requestOwnedUpload(
    ownPapers(s),
    {
      typeKey: DOCUMENT_TYPES.proof,
      ownerEntityType: PROOF_OWNER,
      ownerEntityId: personId,
      // The title never names a dependant; titles show in lists and notifications.
      title: 'Proof for insurance',
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
    },
    deps,
  );
}

export async function completeProofUpload(
  s: ScopedSession,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<{ documentId: string }> {
  const intent = await intentOwner(s, intentId);
  if (intent.ownerType !== PROOF_OWNER) throw new NotFoundError();
  await subjectPerson(s, intent.ownerId, p['benefits.enrolment.manage']);
  const result = await completeUpload(ownPapers(s), intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  return { documentId: result.document.id };
}

export async function proofDownload(s: ScopedSession, documentId: string, deps: DocumentDeps = {}) {
  const [row] = await s.tx
    .select({ ownerType: documentsTable.ownerEntityType, ownerId: documentsTable.ownerEntityId })
    .from(documentsTable)
    .where(and(eq(documentsTable.orgId, s.actor.orgId), eq(documentsTable.id, documentId)));
  if (!row || row.ownerType !== PROOF_OWNER) throw new NotFoundError();
  await subjectPerson(s, row.ownerId, p['benefits.enrolment.read']);
  return requestDownload(ownPapers(s), documentId, {}, deps);
}

/** The member a card with this number belongs to, on a policy. */
async function memberByNumber(s: ScopedSession, policyId: string, memberNumber: string) {
  const rows = await s.tx
    .select()
    .from(benefitMembers)
    .where(
      and(
        eq(benefitMembers.orgId, s.actor.orgId),
        eq(benefitMembers.policyId, policyId),
        eq(benefitMembers.memberNumber, memberNumber.trim()),
        isNull(benefitMembers.coverTo),
      ),
    );
  if (rows.length !== 1) throw new ValidationError('errors.benefits.memberNotMatched');
  return rows[0]!;
}

/**
 * Step 1 of a card upload. One card or many: each file names its member by the insurer's number
 * (the bulk screen takes it from the file name).
 */
export async function requestCardUpload(
  s: ScopedSession,
  input: UploadInput & { policyId: string; memberNumber: string },
  deps: DocumentDeps = {},
) {
  requirePermission(s, p['benefits.enrolment.manage']);
  const member = await memberByNumber(s, input.policyId, input.memberNumber);
  const ticket = await requestOwnedUpload(
    s,
    {
      typeKey: DOCUMENT_TYPES.card,
      ownerEntityType: CARD_OWNER,
      ownerEntityId: member.id,
      title: 'Insurance card',
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
    },
    deps,
  );
  return { ...ticket, memberId: member.id };
}

export async function completeCardUpload(
  s: ScopedSession,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<{ cardId: string; memberId: string }> {
  requirePermission(s, p['benefits.enrolment.manage']);
  const intent = await intentOwner(s, intentId);
  if (intent.ownerType !== CARD_OWNER) throw new NotFoundError();
  const [member] = await s.tx
    .select()
    .from(benefitMembers)
    .where(and(eq(benefitMembers.orgId, s.actor.orgId), eq(benefitMembers.id, intent.ownerId)));
  if (!member) throw new NotFoundError();
  const result = await completeUpload(s, intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  const [card] = await s.tx
    .insert(benefitCards)
    .values({
      orgId: s.actor.orgId,
      memberId: member.id,
      personId: member.personId,
      documentId: result.document.id,
      createdBy: s.actor.userId,
    })
    .returning({ id: benefitCards.id });
  await s.audit({
    action: 'benefits.card.add',
    entityType: AUDIT.member,
    entityId: member.id,
  });
  return { cardId: card!.id, memberId: member.id };
}

export async function cardDownload(s: ScopedSession, cardId: string, deps: DocumentDeps = {}) {
  const [card] = await s.tx
    .select()
    .from(benefitCards)
    .where(and(eq(benefitCards.orgId, s.actor.orgId), eq(benefitCards.id, cardId)));
  if (!card) throw new NotFoundError();
  await subjectPerson(s, card.personId, p['benefits.enrolment.read']);
  return requestDownload(ownPapers(s), card.documentId, {}, deps);
}
