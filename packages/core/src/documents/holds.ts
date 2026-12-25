import { sql } from '@solarhr/db/orm';
import type { ScopedSession } from '../access/scope';
import { ConflictError } from '../errors';

/*
 * Legal holds, as every removal path sees them. A hold is placed and released by the vault module;
 * whether a document is covered by one is decided in one place, the database function
 * `document_is_held` (which reads the view `document_persons`), and a trigger on
 * `document_versions` refuses a purge the services somehow let through.
 *
 * Placing a hold and removing a file take the same advisory lock (exclusive and shared), so a
 * hold cannot land between the check and the deletion of the stored object.
 */

const lockKey = (orgId: string) => `legal-hold:${orgId}`;

/** Taken by whoever places a hold, for the rest of its transaction. */
export async function lockForHold(s: ScopedSession): Promise<void> {
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${lockKey(s.actor.orgId)}, 0))`,
  );
}

export async function isDocumentHeld(s: ScopedSession, documentId: string): Promise<boolean> {
  const result = await s.tx.execute<{ held: boolean }>(
    sql`select document_is_held(${documentId}::uuid) as held`,
  );
  return result.rows[0]?.held === true;
}

/**
 * Refuses to delete or purge a held document. The message does not say "hold": the person a hold
 * is about may be the one asking, and must not learn of it here.
 */
export class MustBeKeptError extends ConflictError {
  constructor() {
    super('errors.documents.mustBeKept');
  }
}

/** Call before any stored object of the document is removed. */
export async function assertNotHeld(s: ScopedSession, documentId: string): Promise<void> {
  await s.tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${lockKey(s.actor.orgId)}, 0))`,
  );
  if (await isDocumentHeld(s, documentId)) throw new MustBeKeptError();
}
