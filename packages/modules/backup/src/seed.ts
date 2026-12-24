import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyBackupReference } from './reference';

/*
 * The backup module's data is only its reference data (./reference.ts); there is no demo data:
 * backups are off in demo mode. Applied with the demo's ids. Idempotent.
 */
export async function seedBackup(db: Database, orgId: string): Promise<{ permissions: number }> {
  const { ctx } = await createReferenceContext(db, orgId, 'backup', { mode: 'demo' });
  return { permissions: await applyBackupReference(ctx) };
}
