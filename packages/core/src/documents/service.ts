import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, gte, lte, ne, sql, type SQL } from '@solarhr/db/orm';
import {
  documentConsents,
  documentTemplates,
  documentTypes,
  documentUploadIntents,
  documentVersions,
  documents,
} from '@solarhr/db';
import { hasPermission } from '../access/actor';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { businessDate } from '../access/actor';
import { getObjectStore, sha256Hex, type ObjectStore } from '../storage';
import { assertUploadAllowed, isSupportedMediaType } from './media';
import { documentPermissions as p, documentsResource, documentTypesResource } from './permissions';
import { isModuleCompletedOwner, resolveDocumentOwner } from './owners';
import { getVirusScanner, type VirusScanner } from './scan';
import { assertNotHeld, isHeldForRemoval, keptError } from './holds';

/*
 * Document store service (CORE-08). Every function takes the caller's ScopedSession, so scope
 * and permission checks apply and every change is audited in the same transaction. Clients never
 * see storage keys: they get short-lived signed URLs after the checks below.
 */

export type DocumentRow = typeof documents.$inferSelect;
export type DocumentVersionRow = typeof documentVersions.$inferSelect;
export type DocumentTypeRow = typeof documentTypes.$inferSelect;

export interface DocumentDeps {
  store?: ObjectStore;
  scanner?: VirusScanner;
  now?: () => Date;
  /** The owner type a module finishes an upload for (see `registerModuleCompletedOwner`). */
  completing?: string;
}

/** Lifetime of signed upload and download URLs. A delivery mechanic, not a policy. */
export const SIGNED_URL_TTL_SECONDS = 120;
/** How long an issued upload URL may be completed. */
export const UPLOAD_INTENT_TTL_SECONDS = 15 * 60;

const storeOf = (deps: DocumentDeps) => deps.store ?? getObjectStore();
const nowOf = (deps: DocumentDeps) => (deps.now ?? (() => new Date()))();

// ---------------------------------------------------------------------------------------------
// Document types

export interface DocumentTypeInput {
  key: string;
  name: string;
  allowedMediaTypes: string[];
  maxSizeBytes: number;
  expires?: boolean | undefined;
  reminderLeadDays?: number[] | undefined;
  retentionDays?: number | null | undefined;
  sensitive?: boolean | undefined;
  readPermission?: string | null | undefined;
  consentRequired?: boolean | undefined;
  consentPurpose?: string | null | undefined;
  consentTextVersion?: string | null | undefined;
  active?: boolean | undefined;
}

export function validateTypeInput(input: DocumentTypeInput): void {
  if (!/^[a-z][a-z0-9_]*$/.test(input.key)) throw new ValidationError('errors.documents.badKey');
  if (
    input.allowedMediaTypes.length === 0 ||
    !input.allowedMediaTypes.every(isSupportedMediaType)
  ) {
    throw new ValidationError('errors.documents.mediaTypeNotSupported');
  }
  if (!Number.isInteger(input.maxSizeBytes) || input.maxSizeBytes <= 0) {
    throw new ValidationError('errors.documents.badMaxSize');
  }
  if ((input.reminderLeadDays ?? []).some((days) => !Number.isInteger(days) || days <= 0)) {
    throw new ValidationError('errors.documents.badLeadTimes');
  }
  if (
    input.retentionDays != null &&
    (!Number.isInteger(input.retentionDays) || input.retentionDays <= 0)
  ) {
    throw new ValidationError('errors.documents.badRetention');
  }
  if (input.consentRequired && (!input.consentPurpose || !input.consentTextVersion)) {
    throw new ValidationError('errors.documents.consentDefinitionMissing');
  }
}

/**
 * Creates or changes a document type (by key). Needs `documents.type.manage`. On a type that
 * exists, a field the input leaves out keeps its stored value (every optional field, consent
 * included): changing the name of "Identity proof" does not turn its consent off. A field given as
 * `null` is cleared. Core's screens reach this only through an approved company change; reference
 * data and tests call it directly.
 */
export async function upsertDocumentType(
  s: ScopedSession,
  input: DocumentTypeInput,
): Promise<DocumentTypeRow> {
  const [existing] = await s.list(documentTypesResource, {
    where: eq(documentTypes.key, input.key),
    limit: 1,
  });
  const keep = <T>(given: T | undefined, stored: T | undefined, fallback: T): T =>
    given !== undefined ? given : existing ? (stored as T) : fallback;
  const merged: DocumentTypeInput = {
    key: input.key,
    name: input.name,
    allowedMediaTypes: input.allowedMediaTypes,
    maxSizeBytes: input.maxSizeBytes,
    expires: keep(input.expires, existing?.expires, false),
    reminderLeadDays: keep(input.reminderLeadDays, existing?.reminderLeadDays, []),
    retentionDays: keep(input.retentionDays, existing?.retentionDays, null),
    sensitive: keep(input.sensitive, existing?.sensitive, false),
    readPermission: keep(input.readPermission, existing?.readPermission, null),
    consentRequired: keep(input.consentRequired, existing?.consentRequired, false),
    consentPurpose: keep(input.consentPurpose, existing?.consentPurpose, null),
    consentTextVersion: keep(input.consentTextVersion, existing?.consentTextVersion, null),
    active: keep(input.active, existing?.active, true),
  };
  validateTypeInput(merged);
  const values = {
    key: merged.key,
    name: merged.name,
    allowedMediaTypes: [...merged.allowedMediaTypes],
    maxSizeBytes: merged.maxSizeBytes,
    expires: merged.expires ?? false,
    reminderLeadDays: [...new Set(merged.reminderLeadDays ?? [])].sort((a, b) => b - a),
    retentionDays: merged.retentionDays ?? null,
    sensitive: merged.sensitive ?? false,
    readPermission: merged.readPermission ?? null,
    consentRequired: merged.consentRequired ?? false,
    consentPurpose: merged.consentPurpose ?? null,
    consentTextVersion: merged.consentTextVersion ?? null,
    active: merged.active ?? true,
  };
  return existing
    ? s.update(documentTypesResource, existing.id, values)
    : s.create(documentTypesResource, values);
}

/** True when anything was ever filed under the type, or is waiting to be, or a template names it. */
export async function documentTypeInUse(s: ScopedSession, type: DocumentTypeRow): Promise<boolean> {
  const orgId = s.actor.orgId;
  const [filed] = await s.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.documentTypeId, type.id)))
    .limit(1);
  const [asked] = await s.tx
    .select({ id: documentUploadIntents.id })
    .from(documentUploadIntents)
    .where(
      and(
        eq(documentUploadIntents.orgId, orgId),
        eq(documentUploadIntents.documentTypeId, type.id),
      ),
    )
    .limit(1);
  const [consented] = await s.tx
    .select({ id: documentConsents.id })
    .from(documentConsents)
    .where(and(eq(documentConsents.orgId, orgId), eq(documentConsents.documentTypeId, type.id)))
    .limit(1);
  const [templated] = await s.tx
    .select({ id: documentTemplates.id })
    .from(documentTemplates)
    .where(and(eq(documentTemplates.orgId, orgId), eq(documentTemplates.documentTypeKey, type.key)))
    .limit(1);
  return Boolean(filed || asked || consented || templated);
}

/**
 * Removes a document type nothing was ever filed under. A type with documents (live, deleted or
 * purged), and a type the product itself files under, cannot be removed: stop offering it with `active: false` instead. Needs
 * `documents.type.manage`.
 */
export async function removeDocumentType(s: ScopedSession, key: string): Promise<void> {
  if (!hasPermission(s.actor, p['documents.type.manage'])) throw new AccessDeniedError();
  const [type] = await s.list(documentTypesResource, {
    where: eq(documentTypes.key, key),
    limit: 1,
  });
  if (!type) throw new NotFoundError('errors.documents.unknownType');
  // A type the product files under (shipped as reference data) is only ever changed.
  if (type.shipped) throw new ConflictError('errors.documents.typeIsProduct');
  if (await documentTypeInUse(s, type)) throw new ConflictError('errors.documents.typeInUse');
  await s.remove(documentTypesResource, type.id);
}

/**
 * Types the actor can use. Any holder of a documents permission may see the catalogue: it holds
 * configuration, not documents.
 */
export async function listDocumentTypes(s: ScopedSession): Promise<DocumentTypeRow[]> {
  if (
    !hasPermission(s.actor, p['documents.document.read']) &&
    !hasPermission(s.actor, p['documents.document.upload']) &&
    !hasPermission(s.actor, p['documents.type.manage'])
  ) {
    throw new AccessDeniedError();
  }
  return s.tx
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.orgId, s.actor.orgId))
    .orderBy(documentTypes.name);
}

export async function getDocumentTypeByKey(
  s: ScopedSession,
  key: string,
): Promise<DocumentTypeRow> {
  const [row] = await s.tx
    .select()
    .from(documentTypes)
    .where(and(eq(documentTypes.orgId, s.actor.orgId), eq(documentTypes.key, key)));
  if (!row || !row.active) throw new NotFoundError('errors.documents.unknownType');
  return row;
}

async function getDocumentTypeById(s: ScopedSession, id: string): Promise<DocumentTypeRow> {
  const [row] = await s.tx
    .select()
    .from(documentTypes)
    .where(and(eq(documentTypes.orgId, s.actor.orgId), eq(documentTypes.id, id)));
  if (!row) throw new NotFoundError('errors.documents.unknownType');
  return row;
}

// ---------------------------------------------------------------------------------------------
// Consent

export interface ConsentInput {
  subjectUserId: string;
  typeKey: string;
  /** The exact text that was shown to the person. */
  text: string;
  /** Defaults to the type's current consent text version. */
  textVersion?: string;
  /** Defaults to now. */
  acceptedAt?: Date;
}

/**
 * Records what a person agreed to when a personal document is collected. The person may record it
 * themselves; recording for someone else needs `documents.consent.record`.
 */
export async function recordConsent(
  s: ScopedSession,
  input: ConsentInput,
  deps: DocumentDeps = {},
) {
  const type = await getDocumentTypeByKey(s, input.typeKey);
  if (!type.consentRequired || !type.consentPurpose || !type.consentTextVersion) {
    throw new ValidationError('errors.documents.consentNotRequired');
  }
  const own = s.actor.userId !== null && s.actor.userId === input.subjectUserId;
  if (!own && !hasPermission(s.actor, p['documents.consent.record'])) throw new AccessDeniedError();
  if (input.text.trim().length < 10)
    throw new ValidationError('errors.documents.consentTextMissing');
  const [row] = await s.tx
    .insert(documentConsents)
    .values({
      orgId: s.actor.orgId,
      subjectUserId: input.subjectUserId,
      documentTypeId: type.id,
      purpose: type.consentPurpose,
      textVersion: input.textVersion ?? type.consentTextVersion,
      textSha256: createHash('sha256').update(input.text).digest('hex'),
      acceptedAt: input.acceptedAt ?? nowOf(deps),
      recordedBy: s.actor.userId ?? input.subjectUserId,
    })
    .returning();
  await s.audit({
    action: 'document.consent.record',
    entityType: 'documents.document_type',
    entityId: type.id,
    metadata: {
      subjectUserId: input.subjectUserId,
      purpose: type.consentPurpose,
      textVersion: row!.textVersion,
      onBehalf: !own,
    },
  });
  return row!;
}

/** True when the person has a current, not withdrawn consent for the type's purpose and text. */
export async function hasConsent(
  s: ScopedSession,
  subjectUserId: string,
  type: DocumentTypeRow,
): Promise<boolean> {
  if (!type.consentRequired) return true;
  const rows = await s.tx
    .select({ id: documentConsents.id })
    .from(documentConsents)
    .where(
      and(
        eq(documentConsents.orgId, s.actor.orgId),
        eq(documentConsents.subjectUserId, subjectUserId),
        eq(documentConsents.documentTypeId, type.id),
        eq(documentConsents.purpose, type.consentPurpose ?? ''),
        eq(documentConsents.textVersion, type.consentTextVersion ?? ''),
        sql`${documentConsents.withdrawnAt} is null`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function assertConsent(
  s: ScopedSession,
  type: DocumentTypeRow,
  subjectUserId: string | null | undefined,
): Promise<void> {
  if (!type.consentRequired) return;
  if (!subjectUserId || !(await hasConsent(s, subjectUserId, type))) {
    throw new ValidationError('errors.documents.consentRequired');
  }
}

// ---------------------------------------------------------------------------------------------
// Access

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Loads a document the actor may read and applies the type's rules: sensitive types need
 * `documents.sensitive.read` in a scope covering the document, and a type may require a further
 * permission. Out-of-scope documents are "not found"; in-scope but not allowed is "access denied".
 */
export async function loadReadable(
  s: ScopedSession,
  documentId: string,
): Promise<{ document: DocumentRow; type: DocumentTypeRow }> {
  const document = await s.get(documentsResource, documentId);
  const type = await getDocumentTypeById(s, document.documentTypeId);
  if (
    type.sensitive &&
    !(await s.allows(documentsResource, p['documents.sensitive.read'], document))
  ) {
    throw new AccessDeniedError('errors.documents.sensitiveAccess');
  }
  if (type.readPermission && !(await s.allows(documentsResource, type.readPermission, document))) {
    throw new AccessDeniedError();
  }
  return { document, type };
}

async function versionsOf(s: ScopedSession, documentId: string): Promise<DocumentVersionRow[]> {
  return s.tx
    .select()
    .from(documentVersions)
    .where(
      and(eq(documentVersions.orgId, s.actor.orgId), eq(documentVersions.documentId, documentId)),
    )
    .orderBy(desc(documentVersions.versionNo));
}

/** What a client may see of a version: never the storage key. */
export interface PublicVersion {
  id: string;
  versionNo: number;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
  source: DocumentVersionRow['source'];
  createdAt: Date;
  purged: boolean;
}

const publicVersion = (v: DocumentVersionRow): PublicVersion => ({
  id: v.id,
  versionNo: v.versionNo,
  fileName: v.fileName,
  mediaType: v.mediaType,
  sizeBytes: v.sizeBytes,
  sha256: v.sha256,
  source: v.source,
  createdAt: v.createdAt,
  purged: v.purgedAt !== null,
});

export interface DocumentDetail {
  document: DocumentRow;
  type: Pick<DocumentTypeRow, 'id' | 'key' | 'name' | 'sensitive' | 'expires'>;
  versions: PublicVersion[];
}

/** One document with its versions. Viewing a sensitive document is audited. */
export async function getDocument(s: ScopedSession, documentId: string): Promise<DocumentDetail> {
  const { document, type } = await loadReadable(s, documentId);
  if (type.sensitive) {
    await s.audit({
      action: 'document.view',
      entityType: documentsResource.type,
      entityId: document.id,
      metadata: { type: type.key },
    });
  }
  return {
    document,
    type: {
      id: type.id,
      key: type.key,
      name: type.name,
      sensitive: type.sensitive,
      expires: type.expires,
    },
    versions: (await versionsOf(s, document.id)).map(publicVersion),
  };
}

export interface ListDocumentsInput {
  ownerEntityType?: string | undefined;
  ownerEntityId?: string | undefined;
  subjectUserId?: string | undefined;
  typeKey?: string | undefined;
  includeDeleted?: boolean | undefined;
  limit?: number | undefined;
  /** Only documents whose expiry date is in this range (both ends included, YYYY-MM-DD). */
  expiresFrom?: string | undefined;
  expiresTo?: string | undefined;
  /** For a caller that must see every match: refuse rather than return a list cut at `limit`. */
  complete?: boolean | undefined;
}

/** Documents the actor may read (sensitive ones only when `documents.sensitive.read` covers them). */
export async function listDocuments(
  s: ScopedSession,
  input: ListDocumentsInput = {},
): Promise<{ document: DocumentRow; typeKey: string; typeName: string }[]> {
  const conditions: SQL[] = [];
  if (input.ownerEntityType) conditions.push(eq(documents.ownerEntityType, input.ownerEntityType));
  if (input.ownerEntityId) conditions.push(eq(documents.ownerEntityId, input.ownerEntityId));
  if (input.subjectUserId) conditions.push(eq(documents.subjectUserId, input.subjectUserId));
  if (!input.includeDeleted) conditions.push(eq(documents.status, 'active'));
  if (input.expiresFrom) conditions.push(gte(documents.expiresOn, input.expiresFrom));
  if (input.expiresTo) conditions.push(lte(documents.expiresOn, input.expiresTo));
  if (input.typeKey) {
    const type = await getDocumentTypeByKey(s, input.typeKey);
    conditions.push(eq(documents.documentTypeId, type.id));
  }
  const rows = await s.list(documentsResource, {
    where: and(...conditions),
    orderBy: [desc(documents.createdAt)],
    limit: input.limit ?? 200,
  });
  // Counted before the sensitive ones are left out: the database may have had more to give.
  if (input.complete && rows.length === (input.limit ?? 200)) {
    throw new ValidationError('errors.documents.tooMany');
  }
  const types = new Map<string, DocumentTypeRow>();
  const result: { document: DocumentRow; typeKey: string; typeName: string }[] = [];
  for (const row of rows) {
    let type = types.get(row.documentTypeId);
    if (!type) {
      type = await getDocumentTypeById(s, row.documentTypeId);
      types.set(type.id, type);
    }
    if (type.sensitive && !(await s.allows(documentsResource, p['documents.sensitive.read'], row)))
      continue;
    if (type.readPermission && !(await s.allows(documentsResource, type.readPermission, row)))
      continue;
    result.push({ document: row, typeKey: type.key, typeName: type.name });
  }
  return result;
}

/**
 * A document is "system-made" once any of its versions came from the system (generated or signed),
 * whatever created the first one. Such a document takes no version from a user, and it is served
 * as the system made it. A person's own proof (every version an upload) is not affected.
 */
async function latestSystemVersion(
  s: ScopedSession,
  documentId: string,
): Promise<DocumentVersionRow | undefined> {
  const [row] = await s.tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.documentId, documentId),
        ne(documentVersions.source, 'upload'),
      ),
    )
    .orderBy(desc(documentVersions.versionNo))
    .limit(1);
  return row;
}

export class SystemMadeError extends ConflictError {
  constructor() {
    super('errors.documents.systemMade');
  }
}

/** Throws SystemMadeError when the system has put a version on the document. */
export async function assertTakesUserVersions(s: ScopedSession, documentId: string): Promise<void> {
  if (await latestSystemVersion(s, documentId)) throw new SystemMadeError();
}

/**
 * The version a consumer gets when it names none: the latest the system made if the system made
 * any (so a version a user managed to add earlier is never served in its place), else the
 * document's current version.
 */
export async function servedVersionId(
  s: ScopedSession,
  document: Pick<DocumentRow, 'id' | 'currentVersionId'>,
): Promise<string | null> {
  return (await latestSystemVersion(s, document.id))?.id ?? document.currentVersionId;
}

async function pickVersion(
  s: ScopedSession,
  document: DocumentRow,
  versionId: string | undefined,
): Promise<DocumentVersionRow> {
  const id = versionId ?? (await servedVersionId(s, document));
  if (!id) throw new NotFoundError('errors.documents.noVersion');
  const [version] = await s.tx
    .select()
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        eq(documentVersions.documentId, document.id),
        eq(documentVersions.id, id),
      ),
    );
  if (!version) throw new NotFoundError('errors.documents.noVersion');
  if (version.purgedAt) throw new NotFoundError('errors.documents.purged');
  return version;
}

export class IntegrityError extends ConflictError {
  constructor() {
    super('errors.documents.integrity');
  }
}

/** Reads the stored bytes and checks them against the recorded SHA-256. */
export async function readVersionBytes(
  version: Pick<DocumentVersionRow, 'storageKey' | 'sha256' | 'sizeBytes'>,
  deps: DocumentDeps = {},
): Promise<Buffer> {
  const bytes = await storeOf(deps).get(version.storageKey);
  if (!bytes) throw new NotFoundError('errors.documents.missingObject');
  if (bytes.length !== version.sizeBytes || sha256Hex(bytes) !== version.sha256) {
    throw new IntegrityError();
  }
  return bytes;
}

/**
 * Server-side read of a document version with the hash verified. Sensitive reads are audited.
 * For other modules (for example signing) that need the bytes, not a link.
 */
export async function readDocument(
  s: ScopedSession,
  documentId: string,
  options: { versionId?: string } = {},
  deps: DocumentDeps = {},
): Promise<{ document: DocumentRow; version: PublicVersion; bytes: Buffer }> {
  const { document, type } = await loadReadable(s, documentId);
  const version = await pickVersion(s, document, options.versionId);
  const bytes = await readVersionBytes(version, deps);
  if (type.sensitive) {
    await s.audit({
      action: 'document.read',
      entityType: documentsResource.type,
      entityId: document.id,
      metadata: { type: type.key, versionNo: version.versionNo },
    });
  }
  return { document, version: publicVersion(version), bytes };
}

/**
 * Issues a short-lived signed download URL after the permission checks and an integrity check of
 * the stored object. Every download is audited. The URL is the only thing the client receives.
 */
export async function requestDownload(
  s: ScopedSession,
  documentId: string,
  options: { versionId?: string; noStore?: boolean } = {},
  deps: DocumentDeps = {},
): Promise<{ url: string; expiresInSeconds: number; fileName: string; version: PublicVersion }> {
  const { document, type } = await loadReadable(s, documentId);
  const version = await pickVersion(s, document, options.versionId);
  await readVersionBytes(version, deps);
  const url = await storeOf(deps).presignGet(version.storageKey, {
    expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    fileName: version.fileName,
    contentType: version.mediaType,
    ...(options.noStore ? { noStore: true } : {}),
  });
  await s.audit({
    action: 'document.download',
    entityType: documentsResource.type,
    entityId: document.id,
    metadata: { type: type.key, versionNo: version.versionNo, sensitive: type.sensitive },
  });
  return {
    url,
    expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    fileName: version.fileName,
    version: publicVersion(version),
  };
}

// ---------------------------------------------------------------------------------------------
// Storing

export interface DocumentTarget {
  typeKey: string;
  /** Adds a version to this document when set; otherwise a new document is created. */
  documentId?: string | undefined;
  ownerEntityType: string;
  ownerEntityId: string;
  subjectUserId?: string | null | undefined;
  legalEntityId?: string | null | undefined;
  departmentId?: string | null | undefined;
  title: string;
  fileName: string;
  expiresOn?: string | null | undefined;
  /** Start of the retention period (YYYY-MM-DD); defaults to the business date. */
  retentionFrom?: string | undefined;
}

export interface StoreDocumentInput extends DocumentTarget {
  mediaType: string;
  bytes: Uint8Array;
  /**
   * Who made the file. Left out, it is the system's: the document is then closed to versions from
   * people and consumers are served the system's version (fails closed, so a module that forgets
   * to say is safe). Only a person's own file is stored with `source: 'upload'`, named explicitly.
   */
  source?: DocumentVersionRow['source'];
}

function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  return base.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'file';
}

function validateExpiry(type: DocumentTypeRow, expiresOn: string | null | undefined): void {
  if (type.expires && !expiresOn) throw new ValidationError('errors.documents.expiryRequired');
  if (!type.expires && expiresOn) throw new ValidationError('errors.documents.expiryNotAllowed');
  if (expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn))
    throw new ValidationError('errors.core.badDate');
}

interface Commit {
  target: DocumentTarget;
  type: DocumentTypeRow;
  documentId: string;
  versionId: string;
  storageKey: string;
  mediaType: string;
  size: number;
  sha256: string;
  source: DocumentVersionRow['source'];
  scanStatus: DocumentVersionRow['scanStatus'];
}

/** Inserts the document (or locks it) and the new version. The object is already in storage. */
async function commitVersion(
  s: ScopedSession,
  c: Commit,
  deps: DocumentDeps,
): Promise<{ document: DocumentRow; version: DocumentVersionRow }> {
  const { target, type } = c;
  let document: DocumentRow;
  let versionNo = 1;
  if (target.documentId) {
    // Changing a document needs the upload permission in a scope covering it.
    const existing = await s.get(documentsResource, target.documentId);
    if (existing.documentTypeId !== type.id)
      throw new ValidationError('errors.documents.typeMismatch');
    if (existing.status !== 'active') throw new ConflictError('errors.documents.notActive');
    const [last] = await versionsOf(s, existing.id);
    versionNo = (last?.versionNo ?? 0) + 1;
    document = await s.update(documentsResource, existing.id, {
      currentVersionId: c.versionId,
      ...(target.expiresOn !== undefined && type.expires ? { expiresOn: target.expiresOn } : {}),
    });
  } else {
    const today = businessDate('Asia/Kolkata', nowOf(deps));
    document = await s.create(documentsResource, {
      id: c.documentId,
      documentTypeId: type.id,
      ownerEntityType: target.ownerEntityType,
      ownerEntityId: target.ownerEntityId,
      subjectUserId: target.subjectUserId ?? null,
      legalEntityId: target.legalEntityId ?? null,
      departmentId: target.departmentId ?? null,
      title: target.title,
      status: 'active',
      currentVersionId: c.versionId,
      expiresOn: type.expires ? (target.expiresOn ?? null) : null,
      retentionUntil: type.retentionDays
        ? addDays(target.retentionFrom ?? today, type.retentionDays)
        : null,
    });
  }
  const [version] = await s.tx
    .insert(documentVersions)
    .values({
      id: c.versionId,
      orgId: s.actor.orgId,
      documentId: document.id,
      versionNo,
      storageKey: c.storageKey,
      fileName: cleanFileName(target.fileName),
      mediaType: c.mediaType,
      sizeBytes: c.size,
      sha256: c.sha256,
      source: c.source,
      scanStatus: c.scanStatus,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'document.version.add',
    entityType: documentsResource.type,
    entityId: document.id,
    metadata: {
      type: type.key,
      versionNo,
      sizeBytes: c.size,
      mediaType: c.mediaType,
      sha256: c.sha256,
      source: c.source,
    },
  });
  return { document, version: version! };
}

function storageKeyFor(orgId: string, documentId: string, versionId: string): string {
  return `orgs/${orgId}/documents/${documentId}/${versionId}`;
}

/**
 * Stores a file on the server (jobs, generated letters, signed copies, small uploads). Validates
 * media type, size and content, checks consent, scans, writes the object, then the metadata.
 * New upload = new version; nothing is overwritten.
 */
export async function storeDocument(
  s: ScopedSession,
  input: StoreDocumentInput,
  deps: DocumentDeps = {},
): Promise<{ document: DocumentRow; version: DocumentVersionRow }> {
  const type = await getDocumentTypeByKey(s, input.typeKey);
  // An archive is only ever one the product made: a person never files one.
  if (input.mediaType === 'application/zip' && input.source === 'upload') {
    throw new ValidationError('errors.documents.mediaTypeNotAllowed');
  }
  assertUploadAllowed(type, { mediaType: input.mediaType, size: input.bytes.length }, input.bytes);
  validateExpiry(type, input.expiresOn);
  // A new version never changes who the document is about: the existing record decides.
  const subjectUserId = input.documentId
    ? (await s.get(documentsResource, input.documentId)).subjectUserId
    : input.subjectUserId;
  await assertConsent(s, type, subjectUserId ?? undefined);

  const verdict = await (deps.scanner ?? getVirusScanner()).scan({
    bytes: input.bytes,
    fileName: input.fileName,
    mediaType: input.mediaType,
  });
  if (verdict.status === 'infected') throw new ValidationError('errors.documents.infected');

  const documentId = input.documentId ?? randomUUID();
  const versionId = randomUUID();
  const storageKey = storageKeyFor(s.actor.orgId, documentId, versionId);
  const store = storeOf(deps);
  await store.put(storageKey, input.bytes, { contentType: input.mediaType });
  try {
    return await commitVersion(
      s,
      {
        target: input,
        type,
        documentId,
        versionId,
        storageKey,
        mediaType: input.mediaType,
        size: input.bytes.length,
        sha256: sha256Hex(input.bytes),
        source: input.source ?? 'generated',
        scanStatus: verdict.status === 'clean' ? 'clean' : 'not_scanned',
      },
      deps,
    );
  } catch (error) {
    await store.delete(storageKey).catch(() => undefined);
    throw error;
  }
}

export interface RequestUploadInput extends DocumentTarget {
  mediaType: string;
  sizeBytes: number;
}

export interface UploadTicket {
  intentId: string;
  url: string;
  method: 'PUT';
  /** Headers the client must send unchanged: the signature covers them. */
  headers: Record<string, string>;
  expiresAt: Date;
}

/**
 * Step 1 of a browser upload: checks permission, type, declared media type and size, consent, and
 * returns a signed PUT URL. The server validates the actual object again in `completeUpload`.
 */
export async function requestUpload(
  s: ScopedSession,
  requested: RequestUploadInput,
  deps: DocumentDeps = {},
): Promise<UploadTicket> {
  if (requested.mediaType === 'application/zip') {
    throw new ValidationError('errors.documents.mediaTypeNotAllowed');
  }
  const type = await getDocumentTypeByKey(s, requested.typeKey);
  let input = requested;
  if (requested.documentId) {
    // A new version of an existing document: its owner and scope come from the record, never
    // from the request, so the scope of a document cannot be changed by uploading to it.
    const existing = await s.get(documentsResource, requested.documentId);
    if (existing.documentTypeId !== type.id)
      throw new ValidationError('errors.documents.typeMismatch');
    // A document the system made (a payslip, a letter, a signed copy) takes no version from a user.
    await assertTakesUserVersions(s, existing.id);
    input = {
      ...requested,
      ownerEntityType: existing.ownerEntityType,
      ownerEntityId: existing.ownerEntityId,
      subjectUserId: existing.subjectUserId,
      legalEntityId: existing.legalEntityId,
      departmentId: existing.departmentId,
    };
  }
  assertUploadAllowed(type, { mediaType: input.mediaType, size: input.sizeBytes });
  validateExpiry(type, input.expiresOn);
  await assertConsent(s, type, input.subjectUserId ?? undefined);

  // Same permission and scope decision as storing, taken before any URL is issued.
  const candidate = {
    orgId: s.actor.orgId,
    subjectUserId: input.subjectUserId ?? null,
    legalEntityId: input.legalEntityId ?? null,
    departmentId: input.departmentId ?? null,
  };
  if (input.documentId) {
    const existing = await s.get(documentsResource, input.documentId);
    if (!(await s.allows(documentsResource, p['documents.document.upload'], existing))) {
      throw new AccessDeniedError();
    }
  } else if (!(await s.allows(documentsResource, p['documents.document.upload'], candidate))) {
    throw new AccessDeniedError();
  }

  const now = nowOf(deps);
  const newDocumentId = input.documentId ?? randomUUID();
  const versionId = randomUUID();
  const storageKey = storageKeyFor(s.actor.orgId, newDocumentId, versionId);
  const expiresAt = new Date(now.getTime() + UPLOAD_INTENT_TTL_SECONDS * 1000);
  const [intent] = await s.tx
    .insert(documentUploadIntents)
    .values({
      orgId: s.actor.orgId,
      documentTypeId: type.id,
      documentId: input.documentId ?? null,
      newDocumentId,
      versionId,
      storageKey,
      ownerEntityType: input.ownerEntityType,
      ownerEntityId: input.ownerEntityId,
      subjectUserId: input.subjectUserId ?? null,
      legalEntityId: input.legalEntityId ?? null,
      departmentId: input.departmentId ?? null,
      title: input.title,
      fileName: cleanFileName(input.fileName),
      declaredMediaType: input.mediaType,
      declaredSizeBytes: input.sizeBytes,
      expiresOn: input.expiresOn ?? null,
      requestedBy: s.actor.userId!,
      expiresAt,
    })
    .returning();
  const url = await storeOf(deps).presignPut(storageKey, {
    expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    contentType: input.mediaType,
    contentLength: input.sizeBytes,
  });
  await s.audit({
    action: 'document.upload.request',
    entityType: documentsResource.type,
    entityId: newDocumentId,
    metadata: { type: type.key, intentId: intent!.id, sizeBytes: input.sizeBytes },
  });
  return {
    intentId: intent!.id,
    url,
    method: 'PUT',
    headers: { 'content-type': input.mediaType, 'content-length': String(input.sizeBytes) },
    expiresAt,
  };
}

/** Scope-free target: owner type and id only. Entity, department and person come from the owner. */
type OwnedFields = 'subjectUserId' | 'legalEntityId' | 'departmentId';
export type OwnedTarget = Omit<DocumentTarget, OwnedFields>;

/**
 * Scope for a document the client describes only by owner. A new document takes it from the
 * owner's registered resolver; a new version of an existing document takes it from the document
 * (which must be readable by the caller and belong to that owner).
 */
async function scopeOfOwned(
  s: ScopedSession,
  target: OwnedTarget,
): Promise<Pick<DocumentTarget, OwnedFields>> {
  if (target.documentId) {
    const existing = await s.get(documentsResource, target.documentId);
    await assertTakesUserVersions(s, existing.id);
    if (
      existing.ownerEntityType !== target.ownerEntityType ||
      existing.ownerEntityId !== target.ownerEntityId
    ) {
      throw new NotFoundError();
    }
    return {
      subjectUserId: existing.subjectUserId,
      legalEntityId: existing.legalEntityId,
      departmentId: existing.departmentId,
    };
  }
  return resolveDocumentOwner(s, target.ownerEntityType, target.ownerEntityId);
}

/** `requestUpload` for client-driven requests: scope comes from the owner registry, not the input. */
export async function requestOwnedUpload(
  s: ScopedSession,
  input: OwnedTarget & { mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
): Promise<UploadTicket> {
  return requestUpload(s, { ...input, ...(await scopeOfOwned(s, input)) }, deps);
}

/** `storeDocument` for client-driven requests: scope comes from the owner registry, not the input. */
export async function storeOwnedDocument(
  s: ScopedSession,
  input: OwnedTarget & { mediaType: string; bytes: Uint8Array },
  deps: DocumentDeps = {},
): Promise<{ document: DocumentRow; version: DocumentVersionRow }> {
  // Bytes that came from a person through a client-driven path are the person's own file.
  return storeDocument(s, { ...input, ...(await scopeOfOwned(s, input)), source: 'upload' }, deps);
}

export type CompleteUploadResult =
  | { status: 'completed'; document: DocumentRow; version: DocumentVersionRow }
  | { status: 'rejected'; code: string };

/**
 * Step 2: the server fetches the uploaded object, checks size, media type and content again,
 * scans it and creates the version. A bad object is deleted and the intent is marked rejected
 * (returned, not thrown, so the rejection is committed).
 */
export async function completeUpload(
  s: ScopedSession,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<CompleteUploadResult> {
  const [intent] = await s.tx
    .select()
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    )
    .for('update');
  if (!intent || intent.requestedBy !== s.actor.userId) throw new NotFoundError();
  if (intent.status !== 'pending') throw new ConflictError('errors.documents.intentClosed');
  // Thrown, not rejected: the upload stays pending for its module to finish.
  if (isModuleCompletedOwner(intent.ownerEntityType) && deps.completing !== intent.ownerEntityType)
    throw new ConflictError('errors.documents.moduleOnly');
  const store = storeOf(deps);
  const reject = async (code: string): Promise<CompleteUploadResult> => {
    await store.delete(intent.storageKey).catch(() => undefined);
    await s.tx
      .update(documentUploadIntents)
      .set({ status: 'rejected', rejectionCode: code })
      .where(eq(documentUploadIntents.id, intent.id));
    await s.audit({
      action: 'document.upload.reject',
      entityType: documentsResource.type,
      entityId: intent.newDocumentId,
      metadata: { code },
    });
    return { status: 'rejected', code };
  };
  if (nowOf(deps) > intent.expiresAt) {
    await s.tx
      .update(documentUploadIntents)
      .set({ status: 'expired' })
      .where(eq(documentUploadIntents.id, intent.id));
    return { status: 'rejected', code: 'errors.documents.intentExpired' };
  }

  const type = await getDocumentTypeById(s, intent.documentTypeId);
  // The system may have put its own version on the document since this upload was requested
  // (it was signed, or regenerated): nothing a user uploads can take its place.
  if (intent.documentId && (await latestSystemVersion(s, intent.documentId))) {
    return reject('errors.documents.systemMade');
  }
  const bytes = await store.get(intent.storageKey);
  if (!bytes) return { status: 'rejected', code: 'errors.documents.missingObject' };
  try {
    assertUploadAllowed(
      type,
      { mediaType: intent.declaredMediaType, size: intent.declaredSizeBytes },
      bytes,
    );
    await assertConsent(s, type, intent.subjectUserId);
  } catch (error) {
    if (error instanceof ValidationError) return reject(error.code);
    throw error;
  }
  const verdict = await (deps.scanner ?? getVirusScanner()).scan({
    bytes,
    fileName: intent.fileName,
    mediaType: intent.declaredMediaType,
  });
  if (verdict.status === 'infected') return reject('errors.documents.infected');

  const result = await commitVersion(
    s,
    {
      target: {
        typeKey: type.key,
        documentId: intent.documentId ?? undefined,
        ownerEntityType: intent.ownerEntityType,
        ownerEntityId: intent.ownerEntityId,
        subjectUserId: intent.subjectUserId,
        legalEntityId: intent.legalEntityId,
        departmentId: intent.departmentId,
        title: intent.title,
        fileName: intent.fileName,
        expiresOn: intent.expiresOn,
      },
      type,
      documentId: intent.newDocumentId,
      versionId: intent.versionId,
      storageKey: intent.storageKey,
      mediaType: intent.declaredMediaType,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      source: 'upload',
      scanStatus: verdict.status === 'clean' ? 'clean' : 'not_scanned',
    },
    deps,
  );
  await s.tx
    .update(documentUploadIntents)
    .set({ status: 'completed' })
    .where(eq(documentUploadIntents.id, intent.id));
  return { status: 'completed', ...result };
}

/**
 * A rule outside the store refused the file before it was completed: the stored object of the
 * caller's own pending upload goes. It is not undone by the refusal's rollback.
 */
export async function dropPendingUpload(
  s: ScopedSession,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<void> {
  const [intent] = await s.tx
    .select()
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (!intent || intent.requestedBy !== s.actor.userId || intent.status !== 'pending') return;
  await storeOf(deps).delete(intent.storageKey);
}

// ---------------------------------------------------------------------------------------------
// Delete, correction, retention

/** Locks a document the actor may change with `permission` (scope applied). */
async function lockWith(
  s: ScopedSession,
  documentId: string,
  permission: string,
): Promise<DocumentRow> {
  const scope = await s.where(documentsResource, permission);
  const [row] = await s.tx
    .select()
    .from(documents)
    .where(and(scope, eq(documents.id, documentId)))
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

/** Marks a document deleted (kept until retention allows a purge). A reason is required. */
export async function deleteDocument(
  s: ScopedSession,
  documentId: string,
  reason: string,
): Promise<DocumentRow> {
  if (reason.trim().length < 3) throw new ValidationError('errors.documents.reasonRequired');
  const before = await lockWith(s, documentId, p['documents.document.delete']);
  if (before.status !== 'active') throw new ConflictError('errors.documents.notActive');
  await assertNotHeld(s, before);
  const [after] = await s.tx
    .update(documents)
    .set({ status: 'deleted', deletedAt: new Date(), updatedBy: s.actor.userId })
    .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, documentId)))
    .returning();
  await s.audit({
    action: 'document.delete',
    entityType: documentsResource.type,
    entityId: documentId,
    before: { status: before.status },
    after: { status: after!.status },
    metadata: { reason },
  });
  return after!;
}

/** The person a document is about (or a reader) flags a correction. */
export async function requestCorrection(
  s: ScopedSession,
  documentId: string,
  note: string,
): Promise<DocumentRow> {
  if (note.trim().length < 3) throw new ValidationError('errors.documents.reasonRequired');
  const { document } = await loadReadable(s, documentId);
  const [after] = await s.tx
    .update(documents)
    .set({
      correctionRequestedAt: new Date(),
      correctionRequestedBy: s.actor.userId,
      correctionNote: note,
    })
    .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, document.id)))
    .returning();
  await s.audit({
    action: 'document.correction.request',
    entityType: documentsResource.type,
    entityId: document.id,
    metadata: { note },
  });
  return after!;
}

export async function resolveCorrection(
  s: ScopedSession,
  documentId: string,
  resolution: string,
): Promise<DocumentRow> {
  const before = await lockWith(s, documentId, p['documents.correction.manage']);
  if (!before.correctionRequestedAt) throw new ConflictError('errors.documents.noCorrectionOpen');
  const [after] = await s.tx
    .update(documents)
    .set({ correctionRequestedAt: null, correctionRequestedBy: null, correctionNote: null })
    .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, documentId)))
    .returning();
  await s.audit({
    action: 'document.correction.resolve',
    entityType: documentsResource.type,
    entityId: documentId,
    metadata: { resolution },
  });
  return after!;
}

/** Documents past retention that wait for an explicit purge confirmation. */
export async function listPurgeDue(s: ScopedSession): Promise<DocumentRow[]> {
  return s.list(documentsResource, {
    where: eq(documents.status, 'purge_due'),
    orderBy: [documents.retentionUntil],
    limit: 500,
  });
}

/**
 * The explicit confirmation step: deletes the stored objects of documents marked `purge_due` and
 * marks them purged. Needs `documents.retention.purge` in scope and a reason; audited per document.
 * Metadata (and the audit trail) stay; the content does not.
 */
export async function confirmPurge(
  s: ScopedSession,
  input: { documentIds: string[]; reason: string },
  deps: DocumentDeps = {},
): Promise<{ purged: number }> {
  if (input.reason.trim().length < 5) throw new ValidationError('errors.documents.reasonRequired');
  if (input.documentIds.length === 0) return { purged: 0 };
  const store = storeOf(deps);
  // Every document is checked before the first object is removed: a stored file cannot be put
  // back when a later one of the batch turns out to be held or not due.
  const batch: DocumentRow[] = [];
  const held: DocumentRow[] = [];
  for (const documentId of new Set(input.documentIds)) {
    const document = await lockWith(s, documentId, p['documents.retention.purge']);
    if (document.status !== 'purge_due') throw new ConflictError('errors.documents.notDueForPurge');
    if (await isHeldForRemoval(s, document.id)) held.push(document);
    batch.push(document);
  }
  // All of them are named, so the rest can be confirmed again without guessing.
  if (held.length > 0) throw keptError(held);
  let purged = 0;
  for (const document of batch) {
    const versions = await versionsOf(s, document.id);
    for (const version of versions) {
      if (version.purgedAt) continue;
      await store.delete(version.storageKey);
      await s.tx
        .update(documentVersions)
        .set({ purgedAt: new Date() })
        .where(eq(documentVersions.id, version.id));
    }
    await s.tx
      .update(documents)
      .set({ status: 'purged', purgedAt: new Date(), purgedBy: s.actor.userId })
      .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, document.id)));
    await s.audit({
      action: 'document.purge',
      entityType: documentsResource.type,
      entityId: document.id,
      metadata: { reason: input.reason, versions: versions.length },
    });
    purged += 1;
  }
  return { purged };
}
