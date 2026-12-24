import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyPettyCashReference } from './reference';
import { registerPettyCashModule } from './register';

/** Petty cash's permissions, workflows, document type, limits and pack on the demo organisation. */
export async function seedPettyCash(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerPettyCashModule();
  const { ctx } = await createReferenceContext(db, orgId, 'pettycash', { mode: 'demo' });
  return { permissions: await applyPettyCashReference(ctx) };
}
