import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedOffers } from './seed';

export { DEMO_REMINDER_DAYS, DEMO_VALIDITY_DAYS } from './seed';

/** Adds the offers permissions, settings, workflows, document types and templates to a seeded test database. */
export async function seedOffersForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  return seedOffers(t.client.db, t.orgId);
}
