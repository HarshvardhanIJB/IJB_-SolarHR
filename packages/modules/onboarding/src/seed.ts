import { createHash } from 'node:crypto';
import { onboardingInsuranceRules, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import {
  applyOnboardingReference,
  STARTER_CHECKLIST,
  STARTER_SETTINGS,
  type OnboardingReferenceSummary,
} from './reference';
import './register';

/*
 * Demo data of onboarding (WP-17): onboarding's reference data (./reference.ts, with the demo's
 * ids), then who may be covered by insurance, with invented limits an administrator replaces with
 * the company's own. Idempotent.
 */

const demoId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:onboarding:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

// The demo's numbers and checklist are the reference starting values (./reference.ts).
export const DEMO_TO_FOLLOW_DAYS = STARTER_SETTINGS.toFollowDays;
export const DEMO_DUE_DAYS_BEFORE_JOINING = STARTER_SETTINGS.dueDaysBeforeJoining;
export const DEMO_REMINDER_DAYS = STARTER_SETTINGS.reminderDays;
export const DEMO_FY_START_MONTH = STARTER_SETTINGS.fyStartMonth;
export const DEMO_MINOR_AGE_YEARS = STARTER_SETTINGS.minorAgeYears;
export const DEMO_CHECKLIST = STARTER_CHECKLIST;
const FROM = '2024-04-01';

const INSURANCE_RULES = [
  { relation: 'spouse', label: 'Spouse', maxAgeYears: null, maxCount: 1 },
  { relation: 'child', label: 'Child', maxAgeYears: 25, maxCount: 3 },
  { relation: 'father', label: 'Father', maxAgeYears: null, maxCount: 1 },
  { relation: 'mother', label: 'Mother', maxAgeYears: null, maxCount: 1 },
];

export type OnboardingSeedSummary = OnboardingReferenceSummary;

export async function seedOnboarding(db: Database, orgId: string): Promise<OnboardingSeedSummary> {
  return db.transaction(async (tx) => {
    const { ctx } = await createReferenceContext(tx as unknown as Database, orgId, 'onboarding', {
      mode: 'demo',
    });
    const summary = await applyOnboardingReference(ctx);

    for (const rule of INSURANCE_RULES) {
      await tx
        .insert(onboardingInsuranceRules)
        .values({ id: demoId(`insurance:${rule.relation}`), orgId, effectiveFrom: FROM, ...rule })
        .onConflictDoNothing();
    }
    return summary;
  });
}
