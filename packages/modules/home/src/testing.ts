import { seedSettlements } from '@solarhr/module-settlements/seed';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { setLeaveClockOverride } from '@solarhr/module-leave';
import { seedAssets } from '@solarhr/module-assets/seed';
import { seedExpenses } from '@solarhr/module-expenses/seed';
import { seedMovements } from '@solarhr/module-movements/seed';
import { seedOffboarding } from '@solarhr/module-offboarding/seed';
import { seedHelpdeskReference } from '@solarhr/module-helpdesk/seed';
import { seedLearning } from '@solarhr/module-learning/seed';
import { seedPerformance } from '@solarhr/module-performance/seed';
import { seedEngagement } from '@solarhr/module-engagement/seed';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { seedJoiningForTest } from '@solarhr/module-joining/testing';
import { seedOffersForTest } from '@solarhr/module-offers/testing';
import { seedOnboardingForTest } from '@solarhr/module-onboarding/testing';
import { seedPayrollOutputsForTest } from '@solarhr/module-payroll-outputs/testing';
import { seedStatutory } from '@solarhr/module-statutory';
import { seedRecruitmentForTest } from '@solarhr/module-recruitment/testing';

export { addEmployeeLogin, grantRole } from '@solarhr/module-payroll-run/testing';
export {
  TEAM_KEYS,
  addWorkedDay,
  createTeamFixture,
  removeTeamFixture,
  teamNames,
  type TeamFixture,
  type TeamKey,
} from '@solarhr/module-period-close/testing';

/**
 * Everything the home reads from, in the order `pnpm db:seed` runs it: statutory packs, compensation,
 * attendance, leave, period close, payroll run, recruitment, offers, onboarding and joining
 * (their permissions, workflows, policies and demo data) on top of the base seed.
 */
export async function seedHomeForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  await seedPayrollOutputsForTest(t);
  await seedStatutory(t.client.db, t.orgId);
  await seedRecruitmentForTest(t);
  await seedOffersForTest(t);
  await seedOnboardingForTest(t);
  await seedJoiningForTest(t);
  await seedExpenses(t.client.db, t.orgId);
  await seedAssets(t.client.db, t.orgId);
  await seedPeopleRequests(t.client.db, t.orgId);
  await seedMovements(t.client.db, t.orgId);
  await seedSettlements(t.client.db, t.orgId);
  await seedOffboarding(t.client.db, t.orgId);
  await seedPerformance(t.client.db, t.orgId);
  await seedHelpdeskReference(t.client.db, t.orgId);
  await seedEngagement(t.client.db, t.orgId);
  await seedLearning(t.client.db, t.orgId);
}

export const TZ = 'Asia/Kolkata';
/** An instant in the organisation's zone, for pinning the clocks in tests. */
export const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));

/** Fixes the clocks the home reads (attendance and leave); pass null to restore the real ones. */
export function pinClocks(fn: (() => Date) | null): void {
  setClockOverride(fn);
  setLeaveClockOverride(fn);
}
