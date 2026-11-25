import type { PackDefinition } from '@solarhr/rules';
import { CATEGORY_DIMENSION, GRADE_DIMENSION, POLICY_PACK } from './constants';

/*
 * The company's expense policy as one rule pack. The per-category fields are lookups keyed by grade
 * and expense category, so the whole matrix is one table per field in the rules studio (download,
 * edit, upload as a draft, approve); a `default` value answers for any grade and category without its
 * own row. Nothing of it is a literal in code: invented demo values are seeded by `seed-packs.ts`;
 * the company enters its own. Amounts are rupees in the studio, paise in the engine.
 */

const dims = [GRADE_DIMENSION, CATEGORY_DIMENSION];

const money = (name: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: dims,
  result: 'money' as const,
  label,
});
const flag = (name: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: dims,
  result: 'boolean' as const,
  label,
});
const choice = (name: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: dims,
  result: 'text' as const,
  label,
});

export const expensePolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Expense policy by grade and category',
  description:
    'What a grade may claim per category: whether it is allowed, the limit per bill, per day and per month (0 = no limit), whether a line over its limit is blocked or goes for an exception approval, when a bill file is needed, whether the paper originals are needed before payment, and which categories are taxable when reimbursed. Also how long a claim may wait after the bill date and the amounts that add an approver.',
  regimeAware: false,
  fields: [
    flag('allowed', 'Grade may claim this category'),
    money('limit_per_bill', 'Most for one bill (0 = no limit)'),
    money('limit_per_day', 'Most for one day in this category (0 = no limit)'),
    money('limit_per_month', 'Most for one month in this category (0 = no limit)'),
    choice(
      'over_limit_action',
      'A line over its limit is blocked (block) or needs an exception approval (exception)',
    ),
    money(
      'file_required_over',
      'A bill file is needed for a bill of at least this amount (0 = every bill)',
    ),
    flag('originals_required', 'The paper originals must be received before payment'),
    flag('taxable_when_reimbursed', 'The amount is taxable when reimbursed'),
    {
      name: 'claim_window_days',
      kind: 'count',
      label: 'Days after the bill date a claim may still be made (0 = no limit)',
    },
    {
      name: 'claim_window_action',
      kind: 'text',
      options: ['block', 'exception'],
      label: 'A bill older than the window is blocked or needs an exception approval',
    },
    {
      name: 'finance_approval_above',
      kind: 'money',
      label: 'A claim of at least this amount also needs finance’s approval (0 = never)',
    },
    {
      name: 'director_approval_above',
      kind: 'money',
      label: 'A claim of at least this amount also needs a director’s approval (0 = never)',
    },
  ],
};

export const EXPENSE_PACKS: readonly PackDefinition[] = [expensePolicyPack];
export const POLICY_FIELDS = expensePolicyPack.fields.map((f) => f.name);
