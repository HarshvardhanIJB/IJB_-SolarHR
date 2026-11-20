import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedCompensation } from './seed';

export { REVIEWER_EMAIL, DEMO_PAID_SEATS } from './seed';

/** Adds permissions, workflows, packs and the demo structure to a seeded test database. */
export async function seedCompensationForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  options: { demoData?: boolean } = {},
) {
  return seedCompensation(t.client.db, t.orgId, options);
}
