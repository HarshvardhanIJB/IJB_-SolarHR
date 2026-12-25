import { sql } from '@solarhr/db/orm';
import { registerBackupObjectSource, type ObjectEntry } from '@solarhr/module-backup';

/*
 * Confidential attachments are objects in the bucket outside the document store, so a backup must
 * list them or a restore would bring the matters back without their files. What the backup is told is
 * each file's random storage key, size and checksum (`conf_backup_objects`, which answers only the
 * backup's own system session): never a matter, a party, a file name or a date. The backup keeps
 * those keys to itself and shows only counts and a total size over every object together.
 */
export const BACKUP_SOURCE = 'helpdesk.confidential_attachments';

export function registerConfidentialBackupSource(): void {
  registerBackupObjectSource(BACKUP_SOURCE, async (s): Promise<ObjectEntry[]> => {
    const result = await s.tx.execute<{ storage_key: string; size_bytes: number; sha256: string }>(
      sql`select storage_key, size_bytes, sha256 from conf_backup_objects()`,
    );
    return result.rows.map((row) => ({
      key: row.storage_key,
      size: Number(row.size_bytes),
      sha256: row.sha256,
    }));
  });
}
