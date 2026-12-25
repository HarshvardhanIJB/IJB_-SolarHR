import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyTaxDeclarationsReference } from './reference';
import { registerTaxDeclarationsModule } from './register';

/*
 * The module's data: its reference data (./reference.ts), applied with the demo's ids. Demo
 * declarations are made through the product by the demo story. Idempotent.
 */

export async function seedTaxDeclarations(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  registerTaxDeclarationsModule();
  const { ctx } = await createReferenceContext(db, orgId, 'tax-declarations', { mode: 'demo' });
  const permissions = await applyTaxDeclarationsReference(ctx);
  return { permissions };
}
