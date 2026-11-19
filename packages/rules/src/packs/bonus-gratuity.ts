/**
 * `bonus` and `gratuity` — regime-aware (Payment of Bonus Act 1965 / Payment of Gratuity Act 1972
 * before 21 Nov 2025; Code on Wages ch. IV / SS Code ch. V after).
 *
 * Bonus: WP-32 evaluates `monthly_bonus_wage` for every month of the accounting year (eligibility
 * by that month's bonus wage), sums it, then evaluates `annual_bonus` with the sum, the declared
 * rate (between minimum and maximum; allocable-surplus calculation is out of scope) and days
 * worked. Gratuity: `amount` with the last drawn gratuity_wage and the service split into
 * completed years plus extra months.
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import {
  BASELINE,
  CODES_IN_FORCE,
  IN,
  bool,
  components,
  count,
  formula,
  money,
  rate,
  seed,
  type Seeded,
} from './seed';

export const bonusPack: PackDefinition = {
  key: 'bonus',
  label: 'Statutory bonus',
  regimeAware: true,
  fields: [
    {
      name: 'eligibility_wage_ceiling',
      kind: 'money',
      label: 'Eligible when monthly bonus wage does not exceed',
    },
    {
      name: 'calculation_ceiling',
      kind: 'money',
      label: 'Bonus computed on at most this (or the minimum wage, if higher)',
    },
    { name: 'minimum_rate', kind: 'rate' },
    { name: 'maximum_rate', kind: 'rate' },
    {
      name: 'minimum_amount',
      kind: 'money',
      label: 'Minimum bonus amount (if higher than the minimum rate)',
    },
    { name: 'minimum_days_worked', kind: 'count' },
    {
      name: 'payment_within_months',
      kind: 'count',
      label: 'Pay within this many months of the accounting year end',
    },
    {
      name: 'monthly_bonus_wage',
      kind: 'formula',
      result: 'money',
      variables: [
        { name: 'bonus_wage', type: 'money' },
        { name: 'minimum_wage_monthly', type: 'money' },
      ],
    },
    {
      name: 'annual_bonus',
      kind: 'components',
      variables: [
        { name: 'year_bonus_wages', type: 'money' },
        { name: 'declared_rate', type: 'number' },
        { name: 'days_worked', type: 'number' },
      ],
    },
  ],
};

const MONTHLY = formula(
  'if(bonus_wage <= bonus.eligibility_wage_ceiling, min(bonus_wage, max(bonus.calculation_ceiling, minimum_wage_monthly)), ₹0)',
);
const ANNUAL = components([
  {
    name: 'rate_applied',
    label: 'Rate within statutory limits',
    result: 'number',
    formula: 'clamp(declared_rate, bonus.minimum_rate, bonus.maximum_rate)',
  },
  {
    name: 'bonus',
    label: 'Annual bonus',
    eligibility: 'days_worked >= bonus.minimum_days_worked and year_bonus_wages > ₹0',
    formula: 'max(round_rupee(year_bonus_wages * rate_applied), bonus.minimum_amount)',
  },
]);

const bonusShared = (code: boolean) =>
  ({
    minimum_rate: [
      rate('8.33'),
      prov(
        'assumed',
        ['catalogue'],
        code
          ? 'Confirm Code on Wages s.26: minimum 8.33% or ₹100.'
          : 'Confirm PB Act s.10: minimum 8.33% or ₹100.',
      ),
    ],
    maximum_rate: [
      rate('20'),
      prov(
        'assumed',
        ['catalogue'],
        code ? 'Confirm maximum 20% (Code on Wages s.26).' : 'Confirm maximum 20% (PB Act s.11).',
      ),
    ],
    minimum_amount: [
      money('100'),
      prov(
        'assumed',
        ['catalogue'],
        'Confirm ₹100 minimum bonus (₹60 for employees under 15 not modelled).',
      ),
    ],
    minimum_days_worked: [
      count('30'),
      prov('assumed', ['catalogue'], 'Confirm at least 30 working days in the accounting year.'),
    ],
    payment_within_months: [
      count('8'),
      prov(
        'assumed',
        ['modelKnowledge'],
        'Confirm payment within 8 months of the accounting year end.',
      ),
    ],
    monthly_bonus_wage: [
      MONTHLY,
      prov(
        'assumed',
        ['catalogue', 'bonusNotifications'],
        'Confirm eligibility is tested month by month and the month’s bonus wage is capped at max(calculation ceiling, minimum wage).',
      ),
    ],
    annual_bonus: [
      ANNUAL,
      prov(
        'assumed',
        ['catalogue'],
        'Confirm: declared rate clamped to 8.33–20%, rounded to the rupee, at least ₹100, only with 30+ days worked.',
      ),
    ],
  }) as const;

export const bonusVersions: Seeded[] = [
  seed({
    packKey: 'bonus',
    scope: IN,
    regime: 'old_act',
    effectiveFrom: BASELINE,
    changeNote: 'Payment of Bonus Act 1965 (as amended 2015).',
    fields: {
      eligibility_wage_ceiling: [
        money('21000'),
        prov('assumed', ['catalogue'], 'Confirm ₹21,000 (PB Act s.2(13)).'),
      ],
      calculation_ceiling: [
        money('7000'),
        prov(
          'assumed',
          ['catalogue'],
          'Confirm ₹7,000 or the scheduled-employment minimum wage, whichever higher (PB Act s.12).',
        ),
      ],
      ...bonusShared(false),
    },
  }),
  seed({
    packKey: 'bonus',
    scope: IN,
    regime: 'new_code',
    effectiveFrom: CODES_IN_FORCE,
    changeNote:
      'Code on Wages s.26 with central notifications of 25 Aug 2026 (S.O. 4711(E) eligibility, S.O. 4710(E) calculation as cited by secondary sources), deemed in force from 21 Nov 2025.',
    fields: {
      eligibility_wage_ceiling: [
        money('21000'),
        prov(
          'secondary_only',
          ['bonusNotifications'],
          'Confirm the eligibility ceiling and that the appropriate government for the company’s establishments (state) has notified the same amount.',
          'Central notifications cover the central sphere; Bihar issued its own; no notification found for MH, GJ, RJ, KA, TN or DL.',
        ),
      ],
      calculation_ceiling: [
        money('7000'),
        prov(
          'secondary_only',
          ['bonusNotifications'],
          'Confirm ₹7,000 or the applicable minimum wage, whichever higher (secondary sources differ on “Central Government’s” vs “applicable” minimum wage).',
        ),
      ],
      ...bonusShared(true),
    },
  }),
];

export const gratuityPack: PackDefinition = {
  key: 'gratuity',
  label: 'Gratuity',
  regimeAware: true,
  fields: [
    { name: 'days_wages_per_year', kind: 'count' },
    { name: 'days_divisor', kind: 'count' },
    { name: 'minimum_service_years', kind: 'count' },
    { name: 'fixed_term_minimum_service_years', kind: 'count' },
    {
      name: 'fixed_term_pro_rata',
      kind: 'boolean',
      label: 'Fixed-term staff paid for exact service (pro rata)',
    },
    {
      name: 'part_year_months',
      kind: 'count',
      label: 'Part year counts as a full year when it exceeds this many months',
    },
    { name: 'ceiling', kind: 'money' },
    { name: 'payment_within_days', kind: 'count' },
    {
      name: 'amount',
      kind: 'components',
      variables: [
        { name: 'last_wage', type: 'money' },
        { name: 'completed_years', type: 'number' },
        { name: 'extra_months', type: 'number' },
        { name: 'is_fixed_term', type: 'boolean' },
        { name: 'death_or_disablement', type: 'boolean' },
      ],
    },
  ],
};

const GRATUITY = components([
  {
    name: 'service_years',
    label: 'Service for eligibility (years)',
    result: 'number',
    formula: 'completed_years + extra_months / 12',
  },
  {
    name: 'eligible',
    result: 'boolean',
    formula:
      'death_or_disablement or service_years >= if(is_fixed_term, gratuity.fixed_term_minimum_service_years, gratuity.minimum_service_years)',
  },
  {
    name: 'countable_years',
    label: 'Years counted',
    result: 'number',
    formula:
      'if(is_fixed_term and gratuity.fixed_term_pro_rata, service_years, completed_years + if(extra_months > gratuity.part_year_months, 1, 0))',
  },
  {
    name: 'gratuity',
    label: 'Gratuity',
    eligibility: 'eligible',
    formula:
      'min(round_rupee(last_wage * gratuity.days_wages_per_year / gratuity.days_divisor * countable_years), gratuity.ceiling)',
  },
]);

const gratuityShared = {
  days_wages_per_year: [
    count('15'),
    prov(
      'assumed',
      ['catalogue', 'gratuityCeiling'],
      'Confirm 15 days’ wages per year of service.',
    ),
  ],
  days_divisor: [
    count('26'),
    prov(
      'assumed',
      ['catalogue', 'gratuityCeiling'],
      'Confirm 26 as the divisor for monthly-rated staff.',
    ),
  ],
  minimum_service_years: [
    count('5'),
    prov(
      'assumed',
      ['catalogue'],
      'Confirm 5 years’ continuous service (not for death/disablement), incl. the 4 years 240 days reading.',
    ),
  ],
  part_year_months: [
    count('6'),
    prov('assumed', ['catalogue'], 'Confirm a part year above 6 months counts as a full year.'),
  ],
  ceiling: [
    money('2000000'),
    prov(
      'secondary_only',
      ['gratuityCeiling'],
      'Confirm the ₹20 lakh ceiling (S.O. of 29 Mar 2018 under PG Act; MoLE letter 3 Aug 2026 reportedly says it continues under the SS Code).',
      'No fresh ceiling notification under SS Code s.53 found.',
    ),
  ],
  payment_within_days: [
    count('30'),
    prov('assumed', ['catalogue'], 'Confirm payment within 30 days of becoming payable.'),
  ],
  amount: [
    GRATUITY,
    prov(
      'assumed',
      ['catalogue'],
      'Confirm formula: last wage × 15 / 26 × years counted, nearest rupee, capped; fixed-term staff counted by exact service under the Code.',
    ),
  ],
} as const;

export const gratuityVersions: Seeded[] = [
  seed({
    packKey: 'gratuity',
    scope: IN,
    regime: 'old_act',
    effectiveFrom: BASELINE,
    changeNote: 'Payment of Gratuity Act 1972: no separate rule for fixed-term staff.',
    fields: {
      ...gratuityShared,
      fixed_term_minimum_service_years: [
        count('5'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm fixed-term staff needed 5 years under the PG Act.',
        ),
      ],
      fixed_term_pro_rata: [
        bool(false),
        prov('assumed', ['modelKnowledge'], 'Confirm no pro-rata gratuity before the Code.'),
      ],
    },
  }),
  seed({
    packKey: 'gratuity',
    scope: IN,
    regime: 'new_code',
    effectiveFrom: CODES_IN_FORCE,
    changeNote: 'SS Code ch. V (s.53): fixed-term employees eligible after 1 year, pro rata.',
    fields: {
      ...gratuityShared,
      fixed_term_minimum_service_years: [
        count('1'),
        prov(
          'secondary_only',
          ['gratuityCeiling', 'catalogue'],
          'Confirm fixed-term employees qualify after 1 year.',
        ),
      ],
      fixed_term_pro_rata: [
        bool(true),
        prov(
          'assumed',
          ['catalogue'],
          'Confirm “pro rata” means exact service (years + months/12) rather than the >6-month round-up.',
          'One source says r.33 SS (Central) Rules 2026 rounds a part year over six months up; if that applies to fixed-term staff too, set this to false.',
        ),
      ],
    },
  }),
];
