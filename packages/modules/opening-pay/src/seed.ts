import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyOpeningPayReference } from './reference';
import { registerOpeningPayModule } from './register';

/*
 * The module's data: its reference data (./reference.ts), applied with the demo's ids. Demo figures
 * are brought in through the product by the demo story. Idempotent.
 */

export async function seedOpeningPay(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  registerOpeningPayModule();
  const { ctx } = await createReferenceContext(db, orgId, 'opening-pay', { mode: 'demo' });
  const permissions = await applyOpeningPayReference(ctx);
  return { permissions };
}
