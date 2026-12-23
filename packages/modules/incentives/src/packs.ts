import type { PackDefinition } from '@solarhr/rules';
import { packKeyOf } from './constants';
import { ROUNDINGS, type Kind } from './pure';

type Field = PackDefinition['fields'][number];

/*
 * The rule pack of one scheme. Every scheme has its own pack, `incentive_<code>`: its versions are the
 * scheme's history (effective-dated, approved by a second person in the rules studio). The fields are
 * the common ones plus those of the scheme's kind. Money in the studio is rupees, in the engine paise;
 * shares and attainment are percents with up to two places, read as basis points here.
 */

const text = (name: string, label: string, options?: string[]): Field =>
  options ? { name, kind: 'text', label, options } : { name, kind: 'text', label };

const COMMON: Field[] = [
  text('measure_key', 'Name of the measure the inputs carry (lower case letters, digits, _)'),
  text('eligible_departments', 'Departments (codes, separated by commas); empty = any'),
  text('eligible_grades', 'Grades (codes, separated by commas); empty = any'),
  text('eligible_designations', 'Designations (codes, separated by commas); empty = any'),
  text(
    'eligible_people',
    'Named people (employee codes, separated by commas), eligible in any seat',
  ),
  { name: 'notice_eligible', kind: 'boolean', label: 'People on notice are eligible' },
  text('rounding', 'How a fraction of a paisa is rounded', [...ROUNDINGS]),
  { name: 'cap_per_cycle', kind: 'money', label: 'Most one person earns in a cycle (0 = no cap)' },
  { name: 'cap_per_year', kind: 'money', label: 'Most one person earns in a year (0 = no cap)' },
  text('cap_year', 'The year the yearly cap is counted in', ['fy', 'calendar']),
  text('cycle', 'How long a cycle is', ['weekly', 'biweekly', 'monthly']),
  { name: 'cycle_anchor', kind: 'date', label: 'A date a weekly or bi-weekly cycle starts on' },
  text('pay_component', 'Salary component the incentive is paid under (its code)'),
];

const PART: Field[] = [
  text('person_part', 'A person who joined, left or moved seat mid-cycle', ['by_day', 'cutoff']),
  {
    name: 'cutoff_day',
    kind: 'count',
    label: 'Cut-off: the day of the cycle (1 = first) eligibility is judged on',
  },
  text('short_cycle', 'A cycle cut short by a new version', ['prorate', 'full']),
];

const BY_KIND: Record<Kind, Field[]> = {
  target: [
    { name: 'base_amount', kind: 'money', label: 'Payout at 100 % of the payout rate' },
    {
      name: 'target_value',
      kind: 'count',
      label: "Target per person (0 = taken from each person's target input)",
    },
    {
      name: 'thresholds',
      kind: 'slabs',
      mode: 'flat',
      basis: 'count',
      result: 'rate',
      label: 'Attainment (percent, up to) and the percent of the base paid',
    },
    ...PART,
  ],
  slab: [
    {
      name: 'slabs',
      kind: 'slabs',
      mode: 'flat',
      basis: 'count',
      result: 'money',
      label: 'Units (up to) and the amount paid per unit in the slab',
    },
    text('slab_mode', 'Whether a slab applies to all units or only the units within it', [
      'all_units',
      'within_slab',
    ]),
    ...PART,
  ],
  deal: [
    text('deal_basis', 'The pool of a deal', ['fixed', 'share_of_value']),
    { name: 'deal_amount', kind: 'money', label: 'Fixed amount of a deal' },
    { name: 'deal_share', kind: 'rate', label: 'Share of the deal value' },
  ],
  milestone: [
    { name: 'milestone_amount', kind: 'money', label: 'Amount when a milestone is recorded' },
    {
      name: 'role_shares',
      kind: 'lookup',
      dimensions: ['role'],
      result: 'count',
      label: 'Share of each role, in basis points (together 10 000)',
    },
  ],
  referral: [
    { name: 'referral_amount', kind: 'money', label: 'Amount for a referral' },
    { name: 'referral_days', kind: 'count', label: 'Days the referred joiner must complete' },
  ],
  retention: [
    { name: 'retention_amount', kind: 'money', label: 'Amount for staying' },
    {
      name: 'retention_until',
      kind: 'date',
      label: 'The person must still be employed on this date',
    },
    {
      name: 'clawback_days',
      kind: 'count',
      label: 'Leaving within this many days of that date brings it back',
    },
  ],
};

export const KIND_LABEL: Record<Kind, string> = {
  target: 'target-based',
  slab: 'slab',
  deal: 'per deal',
  milestone: 'project milestone',
  referral: 'referral',
  retention: 'retention',
};

export function schemePack(kind: Kind, code: string, name: string): PackDefinition {
  return {
    key: packKeyOf(code),
    label: `Incentive scheme: ${name}`.slice(0, 200),
    description: `A ${KIND_LABEL[kind]} incentive scheme. Each version is one approved set of terms from its date.`,
    regimeAware: false,
    fields: [...COMMON, ...BY_KIND[kind]],
  };
}
