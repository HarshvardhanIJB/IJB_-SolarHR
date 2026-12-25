import { and, eq, isNull } from '@solarhr/db/orm';
import { documents, documentVersions } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, ConflictError, ValidationError } from '../errors';
import { getObjectStore } from '../storage';
import { documentPermissions as p, documentsResource } from './permissions';
import type { DocumentDeps } from './service';
import { assertNotHeld } from './holds';

/*
 * Removing a file a module made for itself and no longer keeps (a report export past its date). The
 * retention purge is for records of the company: it waits for its sweep and a person's confirmation.
 * This is narrower: only content that was generated, only under an owner type its module registered
 * at start-up as removable, and never anything a person uploaded or signed.
 */

const removable = new Set<string>();
let closed = false;

/**
 * A module says, at start-up, that the files under an owner type of its own are temporary and may
 * be removed. The type must be named after the module; a payslip, a letter or a register is a
 * record and is never registered. After start-up is closed nothing new is taken (the same
 * registration again, from a module loaded twice, changes nothing).
 */
export function registerRemovableFileOwner(moduleName: string, ownerEntityType: string): void {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(ownerEntityType)) {
    throw new Error(`Owner type "${ownerEntityType}" must look like module.record`);
  }
  if (!ownerEntityType.startsWith(`${moduleName}.`)) {
    throw new Error(`Owner type "${ownerEntityType}" is not module "${moduleName}"’s own`);
  }
  if (removable.has(ownerEntityType)) return;
  if (closed) {
    throw new Error(
      `Removable owner types are registered at start-up: "${ownerEntityType}" is late`,
    );
  }
  removable.add(ownerEntityType);
}

/** Start-up is over: the web app and the worker call this once their modules are loaded. */
export function closeRemovableFileOwners(): void {
  closed = true;
}

/**
 * Deletes the stored objects of a generated document and marks its versions and itself purged.
 * Needs `documents.document.delete` in scope; audited. Safe to repeat.
 */
export async function removeGeneratedDocument(
  s: ScopedSession,
  input: { documentId: string; reason: string },
  deps: DocumentDeps = {},
): Promise<{ versions: number }> {
  if (input.reason.trim().length < 5) throw new ValidationError('errors.documents.reasonRequired');
  const document = await s.get(documentsResource, input.documentId);
  if (!(await s.allows(documentsResource, p['documents.document.delete'], document)))
    throw new AccessDeniedError();
  if (!removable.has(document.ownerEntityType))
    throw new ConflictError('errors.documents.notRemovable');
  const versions = await s.tx
    .select()
    .from(documentVersions)
    .where(eq(documentVersions.documentId, document.id))
    .for('update');
  if (versions.some((version) => version.source !== 'generated'))
    throw new ConflictError('errors.documents.notGenerated');
  const held = versions.filter((version) => !version.purgedAt);
  if (held.length === 0 && document.status === 'purged') return { versions: 0 };
  await assertNotHeld(s, document.id);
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
