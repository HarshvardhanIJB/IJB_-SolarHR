import { and, asc, eq, inArray, lt } from '@solarhr/db/orm';
import { documentUploadIntents, type Database } from '@solarhr/db';
import { getObjectStore, type ObjectStore } from '@solarhr/core/storage';
import { now as clockNow } from '../clock';
import { sweepFailure, type SweepFailure } from '../sweep';

/*
 * A bill upload that was started and never finished: the file sits in storage as it was taken, with
 * its place inside, and no capture ever read or blanked it. Once its time is up it is removed.
 */

export async function sweepAbandonedBillUploads(
  db: Database,
  ownerEntityTypes: readonly string[],
  options: { now?: () => Date; store?: ObjectStore } = {},
): Promise<{ removed: number; failures: SweepFailure[] }> {
  const now = options.now ?? clockNow;
  const store = options.store ?? getObjectStore();
  const due = await db
    .select({ id: documentUploadIntents.id })
    .from(documentUploadIntents)
    .where(
      and(
        eq(documentUploadIntents.status, 'pending'),
        inArray(documentUploadIntents.ownerEntityType, [...ownerEntityTypes]),
        lt(documentUploadIntents.expiresAt, now()),
      ),
    )
    .orderBy(asc(documentUploadIntents.expiresAt), asc(documentUploadIntents.id))
    .limit(200);
  let removed = 0;
  const failures: SweepFailure[] = [];
  for (const { id } of due) {
    try {
      // The row is held while its file goes. An upload being finished holds it too, so it is passed
      // over: its file is never removed from under the version being made of it.
      removed += await db.transaction(async (tx) => {
        const [intent] = await tx
          .select({ key: documentUploadIntents.storageKey })
          .from(documentUploadIntents)
          .where(and(eq(documentUploadIntents.id, id), eq(documentUploadIntents.status, 'pending')))
          .for('update', { skipLocked: true });
        if (!intent) return 0;
        // If the file cannot be removed, the upload stays to be tried again.
        await store.delete(intent.key);
        await tx
          .update(documentUploadIntents)
          .set({ status: 'expired' })
          .where(eq(documentUploadIntents.id, id));
        return 1;
      });
    } catch (error) {
      // One file the store will not remove must not keep the others.
      failures.push(sweepFailure(id, error));
    }
  }
  return { removed, failures };
}
