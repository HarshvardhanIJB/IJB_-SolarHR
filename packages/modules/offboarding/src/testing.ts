import type { SeededTestDatabase } from '@solarhr/core/testing';
import { demoOffboardingId, seedOffboarding } from './seed';

export { demoOffboardingId };

/** Adds the offboarding module's permissions, role, workflows, templates and pack to a test database. */
export const seedOffboardingForTest = (t: Pick<SeededTestDatabase, 'client' | 'orgId'>) =>
  seedOffboarding(t.client.db, t.orgId);
