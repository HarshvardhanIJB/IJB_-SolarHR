import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applySettlementsReference } from './reference';
import { registerSettlementsModule } from './register';
import { ensureSettlementPacks } from './seed-packs';

/*
 * Seed for the settlements module (WP-37): settlements' reference data (./reference.ts, with the
 * demo's ids), then the settlement policy pack's invented demo version. Idempotent.
 */

export async function seedSettlements(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number }> {
  registerSettlementsModule();
  const { ctx } = await createReferenceContext(db, orgId, 'settlements', { mode: 'demo' });
  const permissions = await applySettlementsReference(ctx);
  await ensureSettlementPacks(db, orgId, { withDemoValues: options.demoData !== false });
  return { permissions };
}
