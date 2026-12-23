import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyPeopleReference } from './reference';

/*
 * What profile change requests and celebrations (WP-55) need in the demo organisation: people's
 * reference data (./reference.ts, with the demo's ids). There is no invented data here. Idempotent.
 */

export async function seedPeopleRequests(
  db: Database,
  orgId: string,
): Promise<{ permissions: number }> {
  const { ctx } = await createReferenceContext(db, orgId, 'people', { mode: 'demo' });
  const permissions = await applyPeopleReference(ctx);
  return { permissions };
}
