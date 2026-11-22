import type { SeededTestDatabase } from '@solarhr/core/testing';
import type { DocumentDeps } from '@solarhr/core/documents';
import { seedJoining } from './seed';

export {
  DEMO_POLICIES,
  DEMO_TASKS,
  DEMO_PROBATION_DUE_SOON_DAYS,
  DEMO_PROBATION_MAX_TOTAL_MONTHS,
  DEMO_PROBATION_REMINDER_DAYS,
  DEMO_SIGNING_WINDOW_DAYS,
  DEMO_TASK_REMINDER_DAYS,
  DEMO_WELCOME_DAYS_AFTER_JOINING,
} from './seed';

/** Adds joining's permissions, settings, templates, policies and workflows to a seeded test database. */
export async function seedJoiningForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  deps: DocumentDeps = {},
) {
  return seedJoining(t.client.db, t.orgId, deps);
}

export * from './fixtures';
