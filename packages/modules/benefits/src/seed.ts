import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyBenefitsReference } from './reference';
import { registerBenefitsModule } from './register';

/*
 * The benefits module's seed: only its reference data (./reference.ts). The demo's policies,
 * enrolments and claims are made through the product by the demo story's chapter. Idempotent.
 */
export async function seedBenefits(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerBenefitsModule();
  const { ctx } = await createReferenceContext(db, orgId, 'benefits', { mode: 'demo' });
  const permissions = await applyBenefitsReference(ctx);
  return { permissions };
}
