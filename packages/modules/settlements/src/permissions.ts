import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the settlements module (WP-37). Seeded onto the starter roles by
 * `seed.ts`. Verifying and approving go through the approval engine (workflows held as data); the
 * permissions say who may act on the screens. Figures are salary data: seeing them needs its own
 * permission, and every opening of a settlement's figures is audited.
 */
export const settlementPermissions = definePermissions({
  'settlements.settlement.read': 'See final settlements, their stage and deadline (no figures)',
  'settlements.settlement.figures': 'See the figures of a final settlement and its explanation',
  'settlements.settlement.open': 'Start a final settlement for an employment that ends',
  'settlements.settlement.prepare':
    'Compute a settlement, add recoveries, hold it and send it for checking',
  'settlements.settlement.verify': 'Check a final settlement and pass it on for approval',
  'settlements.settlement.approve': 'Approve a final settlement',
  'settlements.statement.own': 'Open your own final settlement statement',
  'settlements.bonus.read': 'See statutory bonus runs, eligibility and the bonus register',
  'settlements.bonus.prepare': 'Open and compute a statutory bonus run and send it for approval',
  'settlements.bonus.approve': 'Approve a statutory bonus run',
  'settlements.gratuity.read': 'See gratuity eligibility, service and liability',
  'settlements.gratuity.accrue': 'Compute the monthly gratuity provision',
});
export type SettlementPermission = keyof typeof settlementPermissions;
const p = settlementPermissions;

/** Permission keys the seed grants to each starter role. */
export const ROLE_GRANTS: Record<string, string[]> = {
  admin: ['settlements.*'],
  hr_admin: [
    p['settlements.settlement.read'],
    p['settlements.settlement.figures'],
    p['settlements.settlement.open'],
    p['settlements.settlement.approve'],
    p['settlements.bonus.read'],
    p['settlements.bonus.approve'],
    p['settlements.gratuity.read'],
    'rules.pack.read',
    'rules.version.manage',
  ],
  payroll: [
    p['settlements.settlement.read'],
    p['settlements.settlement.figures'],
    p['settlements.settlement.open'],
    p['settlements.settlement.prepare'],
    p['settlements.settlement.verify'],
    p['settlements.bonus.read'],
    p['settlements.bonus.prepare'],
    p['settlements.gratuity.read'],
    p['settlements.gratuity.accrue'],
    'rules.pack.read',
  ],
  director: [
    p['settlements.settlement.read'],
    p['settlements.settlement.figures'],
    p['settlements.settlement.approve'],
    p['settlements.bonus.read'],
    p['settlements.bonus.approve'],
    p['settlements.gratuity.read'],
  ],
  hr_executive: [p['settlements.settlement.read']],
};
// Everyone with a person record can open their own statement.
for (const key of [
  'hiring_manager',
  'hr_admin',
  'hr_executive',
  'payroll',
  'director',
  'interviewer',
  'employee',
]) {
  const list = (ROLE_GRANTS[key] ??= []);
  if (!list.includes(p['settlements.statement.own'])) list.push(p['settlements.statement.own']);
}
