import { and, eq, isNull } from '@solarhr/db/orm';
import { documents, documentVersions } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { getObjectStore } from '../storage';
import { documentPermissions as p, documentsResource } from './permissions';
import type { DocumentDeps } from './service';

/*
 * Removing a file a module made for itself and no longer keeps (a report export past its date). The
 * retention purge is for records of the company: it waits for its sweep and a person's confirmation.
 * This is narrower: only content that was generated, only under the owner type the caller names,
 * and never anything a person uploaded or signed.
 */

/**
 * Deletes the stored objects of a generated document and marks its versions and itself purged.
 * Needs `documents.document.delete` in scope; audited. Safe to repeat.
 */
export async function removeGeneratedDocument(
  s: ScopedSession,
  input: { documentId: string; ownerEntityType: string; reason: string },
  deps: DocumentDeps = {},
): Promise<{ versions: number }> {
  if (input.reason.trim().length < 5) throw new ValidationError('errors.documents.reasonRequired');
  const document = await s.get(documentsResource, input.documentId);
  if (!(await s.allows(documentsResource, p['documents.document.delete'], document)))
    throw new AccessDeniedError();
  // Another module's record is not this caller's to remove.
  if (document.ownerEntityType !== input.ownerEntityType) throw new NotFoundError();
  const versions = await s.tx
    .select()
    .from(documentVersions)
    .where(eq(documentVersions.documentId, document.id))
    .for('update');
  if (versions.some((version) => version.source !== 'generated'))
    throw new ConflictError('errors.documents.notGenerated');
  const held = versions.filter((version) => !version.purgedAt);
  if (held.length === 0 && document.status === 'purged') return { versions: 0 };
  const store = deps.store ?? getObjectStore();
  const now = (deps.now ?? (() => new Date()))();
  // The object first: if that fails nothing is recorded as gone.
  for (const version of held) await store.delete(version.storageKey);
  await s.tx
    .update(documentVersions)
    .set({ purgedAt: now })
    .where(and(eq(documentVersions.documentId, document.id), isNull(documentVersions.purgedAt)));
  await s.tx
    .update(documents)
    .set({ status: 'purged', purgedAt: now, purgedBy: s.actor.userId })
    .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, document.id)));
  await s.audit({
    action: 'document.purge',
    entityType: documentsResource.type,
    entityId: document.id,
    metadata: { reason: input.reason, versions: held.length, generated: true },
  });
  return { versions: held.length };
}
