import type { Database } from '@solarhr/db';
import { applyMigrationReference, migrationReferenceId } from './reference';

/* Permissions and the approval route are reference data (reference.ts); there is no demo data here. */

export const migrationSeedId = migrationReferenceId;

export async function seedMigration(db: Database, orgId: string): Promise<{ permissions: number }> {
  return applyMigrationReference({ db, orgId });
}
