import { definePermissions } from '@solarhr/core';

/**
 * Permission catalogue of the expenses module (WP-40). Seeded onto the starter roles by `seed.ts`
 * (this module never edits core's seed). Approving is not a permission: the approval engine
 * resolves the approvers of each claim from its workflow (data). Limits, windows and thresholds
 * are rule-pack data (`expense_policy`), edited in the rules studio.
 */
export const expensePermissions = definePermissions({
  'expenses.claim.create': 'File, edit, submit and withdraw your own expense claims',
  'expenses.claim.read': 'See expense claims, their bills and trail (own, team or wider)',
  'expenses.claim.raise': 'Raise an expense or emergency claim on behalf of someone in scope',
  'expenses.claim.verify': 'Check each bill of a claim, reduce or reject a line, send a claim back',
  'expenses.claim.pay': 'Choose how an approved claim is paid and record the payment',
  'expenses.originals.record': 'Mark the original paper bills of a claim as received',
  'expenses.bill.location.read':
    'See where and when a bill was photographed (the claimant, the uploader and the claim’s approvers always can)',
  'expenses.reader.manage':
    'Ask to switch reading of bill photos on, approve it, switch it off, and set how long places are kept',
  'expenses.spend.read':
    'See spend by category, department and month and the ageing of pending claims',
  'expenses.settings.read': 'See expense categories, projects, cost centres and ledger mapping',
  'expenses.settings.manage':
    'Change expense categories, projects, cost centres and ledger mapping',
  'expenses.export.tally': 'Export paid claims as Tally vouchers',
});
export type ExpensePermission = keyof typeof expensePermissions;
const p = expensePermissions;

/** Permission keys the seed grants to each starter role ([key, scopeLimit] caps the scope). */
export const ROLE_GRANTS: Record<string, (string | [string, 'team' | 'self'])[]> = {
  admin: ['expenses.*'],
  hr_admin: [
    ...Object.keys(p).filter((k) => !['expenses.claim.pay', 'expenses.export.tally'].includes(k)),
    'rules.pack.read',
    'rules.version.manage',
  ],
  hr_executive: [
    'expenses.claim.read',
    'expenses.claim.raise',
    'expenses.claim.verify',
    'expenses.settings.read',
  ],
  payroll: [
    'expenses.claim.read',
    'expenses.claim.verify',
    'expenses.claim.pay',
    'expenses.originals.record',
    'expenses.spend.read',
    'expenses.settings.read',
    'expenses.settings.manage',
    'expenses.export.tally',
    'rules.pack.read',
  ],
  director: ['expenses.claim.read', 'expenses.spend.read', 'expenses.settings.read'],
  hiring_manager: [
    ['expenses.claim.read', 'team'],
    ['expenses.claim.raise', 'team'],
    'expenses.settings.read',
  ],
  interviewer: [['expenses.claim.read', 'self'], 'expenses.settings.read'],
  employee: [['expenses.claim.read', 'self'], 'expenses.settings.read'],
};
// Everyone who works files their own claims.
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
  if (!list.includes('expenses.claim.create')) list.push('expenses.claim.create');
}
