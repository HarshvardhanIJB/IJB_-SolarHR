import type { ScopedSession } from '../access/scope';
import { NotFoundError, ValidationError } from '../errors';

/*
 * Document owners. A document belongs to a record of some module (an employee, a candidate, an
 * offer). Who may read it later is decided by the legal entity, department and person stored on
 * the document, so those values must come from the owner record on the server and never from the
 * client. A module registers, once at import, a resolver per owner type:
 *
 *   registerDocumentOwner('people.employee', async (s, personId) => {
 *     const seat = await loadSeat(s, personId); // the module's own scoped read
 *     if (!seat) return null;                   // not visible to this caller, or does not exist
 *     return { legalEntityId: seat.legalEntityId, departmentId: seat.departmentId, subjectUserId: personId };
 *   });
 *
 * The generic upload, store and render paths (`requestOwnedUpload`, `storeOwnedDocument`,
 * `queueRender`) call the resolver. Returning null (or throwing NotFoundError) is the same "not
 * found" a reader out of scope gets. An owner type nobody registered is refused. Modules that
 * compute scope themselves may keep calling `requestUpload` / `storeDocument` directly (the
 * trusted path); they must never pass client-supplied scope.
 */

export interface OwnerScope {
  legalEntityId: string | null;
  departmentId: string | null;
  subjectUserId: string | null;
}

/** Returns the owner's scope, or null when it does not exist or the caller may not attach documents to it. */
export type OwnerResolver = (s: ScopedSession, ownerId: string) => Promise<OwnerScope | null>;

const owners = new Map<string, OwnerResolver>();

export function registerDocumentOwner(ownerEntityType: string, resolver: OwnerResolver): void {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(ownerEntityType)) {
    throw new Error(`Owner type "${ownerEntityType}" must look like module.record`);
  }
  if (owners.has(ownerEntityType) && owners.get(ownerEntityType) !== resolver) {
    throw new Error(`Document owner type "${ownerEntityType}" is already registered`);
  }
  owners.set(ownerEntityType, resolver);
}

/*
 * Owner types whose uploads only their own module may finish. A module that must do something to a
 * file as it arrives (a bill photo: record where it was taken, blank its location) registers its
 * owner type, and finishes such an upload by naming the type in the call. The generic routes name
 * none, so an upload they are asked to finish for such an owner is refused. An owner type nobody
 * registered here is finished by anyone, as before.
 */
const completedByModule = new Set<string>();

export function registerModuleCompletedOwner(ownerEntityType: string): void {
  completedByModule.add(ownerEntityType);
}

export function isModuleCompletedOwner(ownerEntityType: string): boolean {
  return completedByModule.has(ownerEntityType);
}

/** Test helper: removes a registration. */
export function unregisterDocumentOwner(ownerEntityType: string): void {
  owners.delete(ownerEntityType);
}

export function listDocumentOwnerTypes(): string[] {
  return [...owners.keys()];
}

/** The owner's scope for the caller; unregistered type is a validation error, an unseen owner is "not found". */
export async function resolveDocumentOwner(
  s: ScopedSession,
  ownerEntityType: string,
  ownerEntityId: string,
): Promise<OwnerScope> {
  const resolver = owners.get(ownerEntityType);
  if (!resolver) throw new ValidationError('errors.documents.unknownOwnerType');
  const scope = await resolver(s, ownerEntityId);
  if (!scope) throw new NotFoundError();
  return scope;
}
