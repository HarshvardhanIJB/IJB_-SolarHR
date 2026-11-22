import { and, desc, eq } from '@solarhr/db/orm';
import {
  type FormKind,
  documents,
  documentUploadIntents,
  documentVersions,
  onboardingCases,
  onboardingItemDocuments,
  onboardingItems,
} from '@solarhr/db';
import {
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  completeUpload,
  getDocumentTypeByKey,
  requestDownload,
  requestUpload,
  listDocumentOwnerTypes,
  registerDocumentOwner,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { CASE_OWNER_TYPE, DOCUMENT_TYPES, onboardingPermissions as p } from './permissions';
import { FORM_ITEM_KEYS, FORM_TITLES } from './forms';
import { addEvent, onboardingCasesResource, type CaseAccess } from './context';
import { getItem, markSaved, moveItem } from './items';
import { loadSettings } from './settings';
import { toFollowDueDate } from './state';

/*
 * Documents of a case (ONB-02). The files live in the document store, owned by the case and about
 * the candidate; the owner, the legal entity, the department and the subject are set here from the
 * case, never taken from the caller. A candidate reaches only their own case's documents; staff need
 * `onboarding.document.read` in the case's scope, and every opening is logged by the store.
 */

const MEDIA = {
  pdf: ['application/pdf'],
  image: ['image/jpeg', 'image/png', 'image/webp'],
} as const;

/** The media types a checklist item accepts: its kinds, within what the document type allows. */
export function mediaTypesFor(
  fileKinds: readonly string[] | null,
  typeAllowed: readonly string[],
): string[] {
  const wanted = (fileKinds ?? ['pdf', 'image']).flatMap(
    (k) => (MEDIA as Record<string, readonly string[]>)[k] ?? [],
  );
  return wanted.filter((m) => typeAllowed.includes(m));
}

export interface UploadTypeInfo {
  key: string;
  name: string;
  expires: false;
  sensitive: boolean;
  consentRequired: false;
  consentPurpose: null;
  consentTextVersion: null;
  consentGiven: true;
  allowedMediaTypes: string[];
  maxSizeBytes: number;
}

/**
 * The item a file is filed against: a document of the checklist, or (for HR only, when the candidate
 * cannot sign online) the form of a statutory declaration signed on paper.
 */
async function documentItem(access: CaseAccess, key: string, lock = false) {
  const item = await getItem(access, key, lock);
  if (item.kind === 'section' && key in FORM_ITEM_KEYS) {
    if (access.via !== 'hr') throw new NotFoundError();
    return {
      ...item,
      label: FORM_TITLES[key as FormKind],
      documentTypeKey: DOCUMENT_TYPES.signedForm,
      fileKinds: ['pdf', 'image'],
    };
  }
  if (item.kind !== 'document' || !item.documentTypeKey) throw new NotFoundError();
  return item;
}

/** What the upload control needs for one document item. */
export async function uploadTypeFor(access: CaseAccess, key: string): Promise<UploadTypeInfo> {
  const item = await documentItem(access, key);
  const type = await getDocumentTypeByKey(access.writer, item.documentTypeKey!);
  return {
    key: type.key,
    name: item.label,
    expires: false,
    sensitive: type.sensitive,
    consentRequired: false,
    consentPurpose: null,
    consentTextVersion: null,
    consentGiven: true,
    allowedMediaTypes: mediaTypesFor(item.fileKinds, type.allowedMediaTypes),
    maxSizeBytes: type.maxSizeBytes,
  };
}

/** Step 1 of an upload into a document item: checks, then a signed PUT URL. */
export async function requestItemUpload(
  access: CaseAccess,
  key: string,
  input: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) {
  const item = await documentItem(access, key);
  if (item.status === 'accepted') throw new ConflictError('errors.onboarding.itemLocked');
  const info = await uploadTypeFor(access, key);
  if (!info.allowedMediaTypes.includes(input.mediaType))
    throw new ValidationError('errors.documents.mediaTypeNotSupported');
  const ticket = await requestUpload(
    access.writer,
    {
      typeKey: info.key,
      ownerEntityType: CASE_OWNER_TYPE,
      ownerEntityId: access.row.id,
      subjectUserId: access.row.candidateUserId,
      legalEntityId: access.row.legalEntityId,
      departmentId: access.row.departmentId,
      title: item.label,
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
    },
    deps,
  );
  return { intentId: ticket.intentId, url: ticket.url, headers: ticket.headers };
}

/** Step 2: the server checks the stored object and files it against the item. */
export async function completeItemUpload(
  access: CaseAccess,
  key: string,
  intentId: string,
  deps: DocumentDeps = {},
) {
  const item = await documentItem(access, key, true);
  const [intent] = await access.s.tx
    .select({
      ownerId: documentUploadIntents.ownerEntityId,
      ownerType: documentUploadIntents.ownerEntityType,
    })
    .from(documentUploadIntents)
    .where(
      and(
        eq(documentUploadIntents.orgId, access.s.actor.orgId),
        eq(documentUploadIntents.id, intentId),
      ),
    );
  if (!intent || intent.ownerId !== access.row.id || intent.ownerType !== CASE_OWNER_TYPE)
    throw new NotFoundError();
  const result = await completeUpload(access.writer, intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  await access.s.tx
    .insert(onboardingItemDocuments)
    .values({
      orgId: access.s.actor.orgId,
      itemId: item.id,
      documentId: result.document.id,
      addedBy: access.userId,
      addedVia: access.via,
    })
    .onConflictDoNothing();
  await markSaved(access, key);
  await access.s.audit({
    action: 'onboarding.document.add',
    entityType: 'onboarding.item',
    entityId: item.id,
    metadata: { caseId: access.row.id, key, documentId: result.document.id, via: access.via },
  });
  return { documentId: result.document.id };
}

export interface ItemDocument {
  documentId: string;
  title: string;
  uploadedAt: string;
  addedVia: string;
  /** The newest file is the one that counts. */
  current: boolean;
  fileName: string | null;
  mediaType: string | null;
}

export async function listItemDocuments(access: CaseAccess, key: string): Promise<ItemDocument[]> {
  const item = await documentItem(access, key);
  const rows = await access.s.tx
    .select({
      link: onboardingItemDocuments,
      doc: documents,
      version: documentVersions,
    })
    .from(onboardingItemDocuments)
    .innerJoin(documents, eq(documents.id, onboardingItemDocuments.documentId))
    .leftJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
    .where(eq(onboardingItemDocuments.itemId, item.id))
    .orderBy(desc(onboardingItemDocuments.createdAt));
  return rows.map((r, i) => ({
    documentId: r.doc.id,
    title: r.doc.title,
    uploadedAt: r.link.createdAt.toISOString(),
    addedVia: r.link.addedVia,
    current: i === 0,
    fileName: r.version?.fileName ?? null,
    mediaType: r.version?.mediaType ?? null,
  }));
}

/** A short-lived link to one of the item's files. Audited by the store with the real person's name. */
export async function itemDocumentLink(
  access: CaseAccess,
  key: string,
  documentId: string,
  deps: DocumentDeps = {},
) {
  const item = await getItem(access, key);
  const [link] = await access.s.tx
    .select({ id: onboardingItemDocuments.id })
    .from(onboardingItemDocuments)
    .where(
      and(
        eq(onboardingItemDocuments.itemId, item.id),
        eq(onboardingItemDocuments.documentId, documentId),
      ),
    );
  if (!link) throw new NotFoundError();
  const result = await requestDownload(access.writer, documentId, {}, deps);
  return { url: result.url, fileName: result.fileName, mediaType: result.version.mediaType };
}

/** A document item is sent once it has a file. */
export async function documentProblems(access: CaseAccess, key: string): Promise<string[]> {
  const files = await listItemDocuments(access, key);
  return files.length === 0 ? ['noFile'] : [];
}

/**
 * Marks a mandatory document "to follow": promised for after joining, due a number of days (a
 * setting) after the joining date. Only where the checklist allows it.
 */
export async function markToFollow(access: CaseAccess, key: string): Promise<{ dueDate: string }> {
  const item = await documentItem(access, key, true);
  if (!item.toFollowAllowed) throw new ConflictError('errors.onboarding.toFollowNotAllowed');
  const settings = await loadSettings(access.s.tx, access.s.actor.orgId);
  const dueDate = toFollowDueDate(access.row.joiningDate, settings.toFollowDays);
  await moveItem(access, item, { action: 'to_follow', patch: { toFollowDue: dueDate } });
  return { dueDate };
}

/** HR records that they have seen the original of a document. */
export async function recordOriginalSeen(access: CaseAccess, key: string): Promise<void> {
  const item = await documentItem(access, key, true);
  if (!item.originalRequired) throw new ConflictError('errors.onboarding.originalNotAsked');
  await access.s.tx
    .update(onboardingItems)
    .set({ originalSeenAt: new Date(), originalSeenBy: access.userId })
    .where(eq(onboardingItems.id, item.id));
  await addEvent(access.s, { caseId: access.row.id, itemId: item.id, kind: 'original_seen' });
  await access.s.audit({
    action: 'onboarding.document.original_seen',
    entityType: 'onboarding.item',
    entityId: item.id,
    metadata: { caseId: access.row.id, key },
  });
}

// -------------------------------------------------------------------------- the owner of files

/**
 * Registers the case as a document owner once, at import: the scope and the person a file belongs to
 * come from the case record. The platform's generic routes can attach to a case only for the candidate
 * who owns it or staff who manage cases in scope.
 */
export function registerCaseOwner(): void {
  // The module can be loaded twice by a bundler (two route bundles); the owner is registered once.
  if (listDocumentOwnerTypes().includes(CASE_OWNER_TYPE)) return;
  registerDocumentOwner(CASE_OWNER_TYPE, async (s: ScopedSession, caseId: string) => {
    const mine = s.actor.userType === 'candidate' && s.actor.userId;
    const conditions = [eq(onboardingCases.orgId, s.actor.orgId), eq(onboardingCases.id, caseId)];
    if (mine) conditions.push(eq(onboardingCases.candidateUserId, s.actor.userId!));
    else {
      if (!hasPermission(s.actor, p['onboarding.case.manage'])) return null;
      conditions.push(await s.where(onboardingCasesResource, p['onboarding.case.manage']));
    }
    const [row] = await s.tx
      .select({
        legalEntityId: onboardingCases.legalEntityId,
        departmentId: onboardingCases.departmentId,
        userId: onboardingCases.candidateUserId,
      })
      .from(onboardingCases)
      .where(and(...conditions));
    if (!row) return null;
    return {
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
      subjectUserId: row.userId,
    };
  });
}
