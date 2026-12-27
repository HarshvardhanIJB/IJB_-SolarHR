import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyVaultReference } from './reference';
import { registerVaultModule } from './register';

/** Demo organisation: the module's reference data with the demo's ids. Idempotent. */
export async function seedVault(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerVaultModule();
  const { ctx } = await createReferenceContext(db, orgId, 'vault', { mode: 'demo' });
  return { permissions: await applyVaultReference(ctx) };
}
