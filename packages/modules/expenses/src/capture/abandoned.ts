import { and, eq, inArray, lt } from '@solarhr/db/orm';
import { documentUploadIntents, type Database } from '@solarhr/db';
import { getObjectStore, type ObjectStore } from '@solarhr/core/storage';
import { now as clockNow } from '../clock';

/*
 * A bill upload that was started and never finished: the file sits in storage as it was taken, with
 * its place inside, and no capture ever read or blanked it. Once its time is up it is removed.
 */

export async function sweepAbandonedBillUploads(
  db: Database,
  ownerEntityTypes: readonly string[],
  options: { now?: () => Date; store?: ObjectStore } = {},
): Promise<{ removed: number }> {
  const now = options.now ?? clockNow;
  const store = options.store ?? getObjectStore();
  const due = await db
    .select({ id: documentUploadIntents.id, key: documentUploadIntents.storageKey })
    .from(documentUploadIntents)
    .where(
      and(
        eq(documentUploadIntents.status, 'pending'),
        inArray(documentUploadIntents.ownerEntityType, [...ownerEntityTypes]),
        lt(documentUploadIntents.expiresAt, now()),
      ),
    )
    .limit(200);
  let removed = 0;
  for (const intent of due) {
    // The file first: if it cannot be removed, the upload stays to be tried again.
    await store.delete(intent.key);
    const [closed] = await db
      .update(documentUploadIntents)
      .set({ status: 'expired' })
      .where(
        and(eq(documentUploadIntents.id, intent.id), eq(documentUploadIntents.status, 'pending')),
      )
      .returning({ id: documentUploadIntents.id });
    if (closed) removed += 1;
  }
  return { removed };
}
