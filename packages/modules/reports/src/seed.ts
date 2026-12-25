import type { Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import { applyReportsReference } from './reference';
import { registerReportsModule } from './register-module';

/** Demo organisation: the module's reference data with the demo's ids. Idempotent. */
export async function seedReports(db: Database, orgId: string): Promise<{ permissions: number }> {
  registerReportsModule();
  const { ctx } = await createReferenceContext(db, orgId, 'reports', { mode: 'demo' });
  return { permissions: await applyReportsReference(ctx) };
}
