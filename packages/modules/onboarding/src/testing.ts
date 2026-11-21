import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedOnboarding } from './seed';

export {
  DEMO_CHECKLIST,
  DEMO_DUE_DAYS_BEFORE_JOINING,
  DEMO_FY_START_MONTH,
  DEMO_MINOR_AGE_YEARS,
  DEMO_REMINDER_DAYS,
  DEMO_TO_FOLLOW_DAYS,
} from './seed';

/** Adds the onboarding permissions, settings, checklist, wordings, document types and templates to a seeded test database. */
export async function seedOnboardingForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  return seedOnboarding(t.client.db, t.orgId);
}
