import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyLearningReference } from './reference';
import { registerLearningModule } from './register';

/**
 * Learning's reference data with the demo's ids (./reference.ts). Idempotent. The invented records
 * (certificates, rules, sessions, attempts) come from the demo story, which goes through the
 * services.
 */
export async function seedLearning(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerLearningModule();
  const { ctx } = await createReferenceContext(db, orgId, 'learning', { mode: 'demo' });
  return { permissions: await applyLearningReference(ctx) };
}
