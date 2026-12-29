import { createReferenceContext } from '@solarhr/core';
import type { Database } from '@solarhr/db';
import { applyAutomationReference } from './reference';
import { registerAutomationModule } from './register';

/*
 * The demo organisation's set-up of automation: the reference data only, with the demo's ids. The
 * demo's rules and their history are made by the demo story.
 */
export async function seedAutomationReference(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  registerAutomationModule();
  const { ctx } = await createReferenceContext(db, orgId, 'automation', { mode: 'demo' });
  return applyAutomationReference(ctx);
}
