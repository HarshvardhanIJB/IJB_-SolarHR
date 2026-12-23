import type { Database } from '@solarhr/db';
import { applyBackupReference, backupReferenceId } from './reference';

/*
 * Permissions and the starting retention are reference data (reference.ts); there is no demo data:
 * backups are off in demo mode. Kept under its old names for the demo seed and the tests.
 */

export const backupSeedId = backupReferenceId;

export async function seedBackup(db: Database, orgId: string): Promise<{ permissions: number }> {
  return applyBackupReference({ db, orgId });
}
