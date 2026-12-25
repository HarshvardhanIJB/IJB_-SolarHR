import type { PackDefinition } from '@solarhr/rules';
import { GRADE_DIMENSION, MATERNITY_PACK, POLICY_PACK, TYPE_DIMENSION } from './constants';

/*
 * The company leave policy as a rule pack. Every field is a lookup keyed by grade and leave type, so
 * the whole matrix is one table per field in the rules studio (download, edit, upload as a draft,
 * approve). A `default` value answers for any grade and type without its own row. No value lives in
 * code: invented demo versions are seeded by `seed-packs.ts`; the company enters its own. Statutory
 * minimums live in the `leave_statutory` pack, which this module reads only to flag a shortfall.
 */

const dims = [GRADE_DIMENSION, TYPE_DIMENSION];

const count = (name: string, label: string) => ({
  name,
  kind: 'lookup' as const,
  dimensions: dims,
  result: 'count' as const,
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

export const leavePolicyPack: PackDefinition = {
  key: POLICY_PACK,
  label: 'Leave policy by grade and leave type',
  description:
    'Entitlement per year, how it accrues, who is eligible and after how long, caps, how days are counted, and how long a compensatory day off lasts. Days unless stated. Statutory minimums are in the statutory leave pack and are only compared with these values.',
  regimeAware: false,
  fields: [
    flag('eligible', 'Grade may take this leave type'),
    count('annual_days', 'Entitlement per year (days; half days as 0.5)'),
    choice('accrual_frequency', 'Credited monthly, quarterly or yearly'),
    choice('proration', 'Part periods: daily (by days employed) or full_period_only'),
    count('min_service_days', 'Days of service before the leave starts to accrue'),
    choice(
      'rounding',
      'Rounding of each credit: none, nearest_half, down_half, nearest_whole or down_whole',
    ),
    count('balance_cap_days', 'Highest balance accrual may reach (days; 0 = no cap)'),
    flag('balance_check', 'Refuse a request larger than the available balance'),
    flag('skip_weekly_offs', 'Weekly offs inside a request are not counted'),
    flag('skip_holidays', 'Holidays inside a request are not counted'),
    count('max_consecutive_days', 'Longest single request (days; 0 = no limit)'),
    count('backdate_days', 'How many days after the start a request may still be made'),
    count('comp_off_validity_days', 'Days a compensatory day off stays valid after it is earned'),
    count('comp_off_notice_days', 'Tell the employee this many days before a credit expires'),
  ],
};

const figure = (name: string, label: string) => ({
  name,
  kind: 'count' as const,
  label,
});

export const leaveMaternityPack: PackDefinition = {
  key: MATERNITY_PACK,
  label: 'Maternity leave (statutory)',
  description:
    'Lengths and notice the law sets for maternity leave. These are statutory figures, not company choices; check them with your lawyer before relying on them.',
  regimeAware: false,
  fields: [
    figure('full_weeks', 'Weeks of leave for a birth'),
    figure(
      'reduced_weeks',
      'Weeks in the cases the law lists (such as two or more surviving children)',
    ),
    figure('miscarriage_weeks', 'Weeks after a miscarriage'),
    figure('notice_weeks', 'Weeks of notice before the leave starts'),
  ],
};

export const LEAVE_PACKS: readonly PackDefinition[] = [leavePolicyPack, leaveMaternityPack];

/** Field names, for the reader and the seed. */
export const POLICY_FIELDS = leavePolicyPack.fields.map((f) => f.name);
