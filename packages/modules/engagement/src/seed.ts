import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyEngagementReference } from './reference';
import { registerEngagementModule } from './register';

/* Seed of the module: reference data with the demo's ids. The invented story is the demo's. */
export async function seedEngagement(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  registerEngagementModule();
  const { ctx } = await createReferenceContext(db, orgId, 'engagement', { mode: 'demo' });
  return { permissions: await applyEngagementReference(ctx) };
}
