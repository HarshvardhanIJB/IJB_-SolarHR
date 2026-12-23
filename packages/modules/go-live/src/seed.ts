import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyGoLiveReference } from './reference';
import { registerGoLiveModule } from './register';

/* The go-live module's data is only its reference data (./reference.ts); there is no demo data. Idempotent. */
export async function seedGoLive(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerGoLiveModule();
  const { ctx } = await createReferenceContext(db, orgId, 'go-live', { mode: 'demo' });
  return { permissions: await applyGoLiveReference(ctx) };
}
