import { and, eq, sql } from '@solarhr/db/orm';
import { documentUploadIntents, documents as documentsTable, people } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  completeUpload,
  getDocumentTypeByKey,
  hasConsent,
  listDocuments,
  listDocumentTypes,
  recordConsent,
  requestDownload,
  requestUpload,
  getDocument,
  type DocumentDeps,
  type DocumentTypeRow,
} from '@solarhr/core/documents';
import { PERSON_AUDIT } from './permissions';
import { requireFullPerson, today, type PersonAccess } from './scope';
import { loadSummaries } from './summary';

/*
 * Documents of a person (PPL-04) on top of the WP-04 document store. The person owns the document
 * (`ownerEntityType = people.person`, owner id = person id) and is its subject (so self and team
 * scopes, consent and expiry reminders all attach to the person). The legal entity and department
 * stored on the document are copied from the person's seat here, on the server, never taken from
 * the client.
 */

export const PERSON_OWNER = 'people.person';

export type ExpiryState = 'none' | 'valid' | 'expiring' | 'expired';

export interface PersonDocumentType {
  key: string;
  name: string;
  expires: boolean;
  sensitive: boolean;
  consentRequired: boolean;
  consentPurpose: string | null;
  consentTextVersion: string | null;
  /** The person's consent for this type is on record. */
  consentGiven: boolean;
  allowedMediaTypes: string[];
  maxSizeBytes: number;
}

export interface PersonDocumentView {
  id: string;
  title: string;
  typeKey: string;
  typeName: string;
  expiresOn: string | null;
  expiry: ExpiryState;
  /** Days until expiry (negative once expired); null without an expiry date. */
  daysLeft: number | null;
  uploadedAt: string;
  correctionRequested: boolean;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function expiryOf(
  expiresOn: string | null,
  asOf: string,
  leadDays: readonly number[],
): { expiry: ExpiryState; daysLeft: number | null } {
  if (!expiresOn) return { expiry: 'none', daysLeft: null };
  const daysLeft = daysBetween(asOf, expiresOn);
  const lead = leadDays.length > 0 ? Math.max(...leadDays) : 30;
  return {
    expiry: daysLeft < 0 ? 'expired' : daysLeft <= lead ? 'expiring' : 'valid',
    daysLeft,
  };
}

async function canUpload(s: ScopedSession, personId: string): Promise<PersonAccess> {
  const { access } = await requireFullPerson(s, personId);
  if (!access.manageProfile && !access.self) throw new AccessDeniedError();
  return access;
}

async function scopeColumns(s: ScopedSession, personId: string) {
  const [summary] = await loadSummaries(
    s,
    and(sql`${people.orgId} = ${s.actor.orgId}::uuid`, sql`${people.id} = ${personId}::uuid`)!,
    { ids: [personId] },
  );
  return {
    legalEntityId: summary?.legalEntityId ?? null,
    departmentId: summary?.departmentId ?? null,
  };
}

/** The document types a person can have documents of, with whether consent is already on record. */
export async function personDocumentTypes(
  s: ScopedSession,
  personId: string,
): Promise<PersonDocumentType[]> {
  await requireFullPerson(s, personId);
  const types = (await listDocumentTypes(s)).filter((type) => type.active);
  const out: PersonDocumentType[] = [];
  for (const type of types) {
    out.push({
      key: type.key,
      name: type.name,
      expires: type.expires,
      sensitive: type.sensitive,
      consentRequired: type.consentRequired,
      consentPurpose: type.consentPurpose,
      consentTextVersion: type.consentTextVersion,
      consentGiven: type.consentRequired ? await hasConsent(s, personId, type) : true,
      allowedMediaTypes: type.allowedMediaTypes,
      maxSizeBytes: type.maxSizeBytes,
    });
  }
  return out;
}

/** The person's documents (sensitive types only when the viewer may read them) with expiry state. */
export async function listPersonDocuments(
  s: ScopedSession,
  personId: string,
): Promise<PersonDocumentView[]> {
  await requireFullPerson(s, personId);
  const asOf = await today(s.tx, s.actor.orgId);
  const types = new Map((await listDocumentTypes(s)).map((type) => [type.key, type]));
  const rows = await listDocuments(s, { ownerEntityType: PERSON_OWNER, ownerEntityId: personId });
  return rows.map(({ document, typeKey, typeName }) => {
    const type = types.get(typeKey);
    return {
      id: document.id,
      title: document.title,
      typeKey,
      typeName,
      expiresOn: document.expiresOn,
      ...expiryOf(document.expiresOn, asOf, type?.reminderLeadDays ?? []),
      uploadedAt: document.createdAt.toISOString(),
      correctionRequested: document.correctionRequestedAt !== null,
    };
  });
}

export interface PersonUploadInput {
  typeKey: string;
  documentId?: string | undefined;
  title: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  expiresOn?: string | null | undefined;
}

/** Step 1 of a browser upload for this person: checks, then a signed PUT URL. */
export async function requestPersonUpload(
  s: ScopedSession,
  personId: string,
  input: PersonUploadInput,
  deps: DocumentDeps = {},
) {
  await canUpload(s, personId);
  const scope = await scopeColumns(s, personId);
  const ticket = await requestUpload(
    s,
    {
      typeKey: input.typeKey,
      documentId: input.documentId,
      ownerEntityType: PERSON_OWNER,
      ownerEntityId: personId,
      subjectUserId: personId,
      legalEntityId: scope.legalEntityId,
      departmentId: scope.departmentId,
      title: input.title,
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
      expiresOn: input.expiresOn ?? null,
    },
    deps,
  );
  await s.audit({
    action: 'people.document.upload_requested',
    entityType: PERSON_AUDIT,
    entityId: personId,
    metadata: { typeKey: input.typeKey },
  });
  return ticket;
}

/** Step 2: the server checks the uploaded object and creates the document version. */
export async function completePersonUpload(
  s: ScopedSession,
  personId: string,
  intentId: string,
  deps: DocumentDeps = {},
) {
  await canUpload(s, personId);
  const [intent] = await s.tx
    .select({
      ownerEntityId: documentUploadIntents.ownerEntityId,
      ownerType: documentUploadIntents.ownerEntityType,
    })
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (!intent || intent.ownerEntityId !== personId || intent.ownerType !== PERSON_OWNER) {
    throw new NotFoundError();
  }
  const result = await completeUpload(s, intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  await s.audit({
    action: 'people.document.add',
    entityType: PERSON_AUDIT,
    entityId: personId,
    metadata: { documentId: result.document.id, versionNo: result.version.versionNo },
  });
  return { documentId: result.document.id, versionId: result.version.id };
}

async function ownedDocument(s: ScopedSession, personId: string, documentId: string) {
  await requireFullPerson(s, personId);
  const [row] = await s.tx
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.orgId, s.actor.orgId),
        eq(documentsTable.id, documentId),
        eq(documentsTable.ownerEntityType, PERSON_OWNER),
        eq(documentsTable.ownerEntityId, personId),
      ),
    );
  if (!row) throw new NotFoundError();
}

/** Versions and type of one of the person's documents. */
export async function personDocumentDetail(s: ScopedSession, personId: string, documentId: string) {
  await ownedDocument(s, personId, documentId);
  return getDocument(s, documentId);
}

/** A short-lived download link for one of the person's documents (audited by the store). */
export async function personDocumentDownload(
  s: ScopedSession,
  personId: string,
  documentId: string,
  versionId?: string,
  deps: DocumentDeps = {},
) {
  await ownedDocument(s, personId, documentId);
  return requestDownload(s, documentId, versionId ? { versionId } : {}, deps);
}

/** Records the person's consent for a document type, for the person or by HR on their behalf. */
export async function recordPersonConsent(
  s: ScopedSession,
  personId: string,
  input: { typeKey: string; text: string },
) {
  await canUpload(s, personId);
  const row = await recordConsent(s, {
    subjectUserId: personId,
    typeKey: input.typeKey,
    text: input.text,
  });
  await s.audit({
    action: 'people.consent.record',
    entityType: PERSON_AUDIT,
    entityId: personId,
    metadata: { typeKey: input.typeKey, textVersion: row.textVersion },
  });
  return { id: row.id, textVersion: row.textVersion };
}

export type { DocumentTypeRow };
export { getDocumentTypeByKey };
