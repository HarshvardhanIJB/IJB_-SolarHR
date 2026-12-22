import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the travel module (WP-42). Seeded onto the starter roles by `seed.ts`
 * (this module never edits core's seed). Approving a trip is not a permission: the approval engine
 * resolves the approvers from the workflow (data). What a grade may choose is rule-pack data
 * (`travel_policy`), edited in the rules studio.
 */
export const travelPermissions = definePermissions({
  'travel.trip.create': 'Ask for a trip and an advance, travel, and settle your own trips',
  'travel.trip.read': 'See trips, their legs, advance, actuals and trail (own, team or wider)',
  'travel.payment.record':
    'Record an advance paid, the balance paid to a traveller, a repayment received, and confirm a settlement',
});
export type TravelPermission = keyof typeof travelPermissions;
const p = travelPermissions;

/** Permission keys the seed grants to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['travel.*'],
  hr_admin: ['travel.trip.read', 'rules.pack.read', 'rules.version.manage'],
  hr_executive: ['travel.trip.read'],
  payroll: ['travel.trip.read', 'travel.payment.record', 'rules.pack.read'],
  director: ['travel.trip.read'],
  hiring_manager: [['travel.trip.read', 'team']],
  interviewer: [['travel.trip.read', 'self']],
  employee: [['travel.trip.read', 'self']],
};
// Everyone who works travels on their own account.
for (const key of [
  'hiring_manager',
  'hr_admin',
  'hr_executive',
  'payroll',
  'director',
  'interviewer',
  'employee',
]) {
  const list = ROLE_GRANTS[key]!;
  if (!list.includes(p['travel.trip.create'])) list.push(p['travel.trip.create']);
}
