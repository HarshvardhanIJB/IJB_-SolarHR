import { DEMO_ORG_ID } from '@solarhr/core';
import { demoDatabaseMarker, type Database } from '@solarhr/db';

export { grantDemoPermissions, prepareDemoOrg } from './release';

/** Marks a test database as a demo database directly (the real release step only does it on an empty one). */
export async function markDemoDatabaseForTest(db: Database): Promise<void> {
  await db.insert(demoDatabaseMarker).values({ orgId: DEMO_ORG_ID });
}
