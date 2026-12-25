import { and, eq } from '@solarhr/db/orm';
import { documentUploadIntents, documents as documentsTable } from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  completeUpload,
  getDocument,
  listDocuments,
  requestDownload,
  requestUpload,
  type DocumentDeps,
} from '@solarhr/core/documents';
import {
  AUDIT,
  FITNESS_DOCUMENT_TYPE,
  REQUEST_OWNER_TYPE,
  SUPPORTING_DOCUMENT_TYPE,
} from './constants';
import { ownPerson, trustedSession } from './person';
import { requestsResource } from './resources';

/*
 * Supporting documents of a leave request (a medical certificate, a birth certificate) through the
 * documents module. The request owns the document and the person is its subject; the legal entity and
 * department are copied from the request on the server, never taken from the client.
 */

export interface LeaveUploadInput {
  title: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  /** The fitness certificate is filed apart from the medical one and anything else. */
  kind?: LeaveDocumentKind | undefined;
}

export type LeaveDocumentKind = 'medical' | 'fitness';

/** Step 1 of a browser upload for the signed-in person's own request: checks, then a signed PUT URL. */
export async function requestLeaveUpload(
  s: ScopedSession,
  requestId: string,
  input: LeaveUploadInput,
  deps: DocumentDeps = {},
) {
  const request = await s.get(requestsResource, requestId);
  const { personId } = await ownPerson(s);
  if (request.personId !== personId) throw new AccessDeniedError();
  if (!['pending', 'approved', 'sent_back'].includes(request.status)) {
    throw new ValidationError('errors.leave.requestClosed');
  }
  if (input.kind === 'fitness' && request.details.fitnessWithinDays === undefined) {
    throw new ValidationError('errors.leave.noFitnessAsked');
  }
  const ticket = await requestUpload(
    s,
    {
      typeKey: input.kind === 'fitness' ? FITNESS_DOCUMENT_TYPE : SUPPORTING_DOCUMENT_TYPE,
      ownerEntityType: REQUEST_OWNER_TYPE,
      ownerEntityId: request.id,
      subjectUserId: request.personId,
      legalEntityId: request.legalEntityId,
      departmentId: request.departmentId,
      title: input.title,
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
      expiresOn: null,
    },
    deps,
  );
  await s.audit({
    action: 'leave.document.upload_requested',
    entityType: AUDIT.document,
    entityId: request.id,
  });
  return ticket;
}

/** Step 2: the server checks the uploaded object and creates the document version. */
export async function completeLeaveUpload(
  s: ScopedSession,
  requestId: string,
  intentId: string,
  deps: DocumentDeps = {},
) {
  const request = await s.get(requestsResource, requestId);
  const { personId } = await ownPerson(s);
  if (request.personId !== personId) throw new AccessDeniedError();
  const [intent] = await s.tx
    .select({
      ownerEntityId: documentUploadIntents.ownerEntityId,
      ownerType: documentUploadIntents.ownerEntityType,
    })
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (!intent || intent.ownerEntityId !== request.id || intent.ownerType !== REQUEST_OWNER_TYPE) {
    throw new NotFoundError();
  }
  const result = await completeUpload(s, intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  await s.audit({
    action: 'leave.document.add',
    entityType: AUDIT.document,
    entityId: request.id,
    metadata: { documentId: result.document.id },
  });
  return { documentId: result.document.id, versionId: result.version.id };
}

export interface LeaveDocumentView {
  id: string;
  title: string;
  uploadedAt: string;
  kind: LeaveDocumentKind;
}

/** Documents attached to a request the caller may see. */
export async function listLeaveDocuments(
  s: ScopedSession,
  requestId: string,
): Promise<LeaveDocumentView[]> {
  const request = await s.get(requestsResource, requestId);
  // Who may see the request was decided by its own scope; the document store is read as the system for it.
  const rows = await listDocuments(trustedSession(s), {
    ownerEntityType: REQUEST_OWNER_TYPE,
    ownerEntityId: request.id,
  });
  return rows.map(({ document, typeKey }) => ({
    id: document.id,
    title: document.title,
    uploadedAt: document.createdAt.toISOString(),
    kind: typeKey === FITNESS_DOCUMENT_TYPE ? ('fitness' as const) : ('medical' as const),
  }));
}

/** A short-lived download link for a document of a request the caller may see (audited by the store). */
export async function leaveDocumentDownload(
  s: ScopedSession,
  requestId: string,
  documentId: string,
  deps: DocumentDeps = {},
) {
  const request = await s.get(requestsResource, requestId);
  const [row] = await s.tx
    .select({ id: documentsTable.id })
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.orgId, s.actor.orgId),
        eq(documentsTable.id, documentId),
        eq(documentsTable.ownerEntityType, REQUEST_OWNER_TYPE),
        eq(documentsTable.ownerEntityId, request.id),
      ),
    );
  if (!row) throw new NotFoundError();
  const t = trustedSession(s);
  await getDocument(t, documentId);
  await s.audit({
    action: 'leave.document.download',
    entityType: AUDIT.document,
    entityId: request.id,
    metadata: { documentId },
  });
  return requestDownload(t, documentId, {}, deps);
}
