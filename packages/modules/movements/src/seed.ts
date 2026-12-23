import { createHash } from 'node:crypto';
import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyMovementsReference } from './reference';
import { registerMovementsModule } from './register';

/*
 * Demo data of the movements module: movements' reference data (./reference.ts, with the demo's
 * ids and its letter templates described as demo wording). There is no invented data here.
 * Idempotent.
 */

export const demoMovementId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:movements:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export async function seedMovements(
  db: Database,
  orgId: string,
): Promise<{ permissions: number; templates: number }> {
  registerMovementsModule();
  const { ctx } = await createReferenceContext(db, orgId, 'movements', { mode: 'demo' });
  return applyMovementsReference(ctx);
}
