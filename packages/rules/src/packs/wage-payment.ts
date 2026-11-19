/**
 * `wage_payment` — pay-by dates, final-settlement deadline and deduction cap (regime-aware:
 * Payment of Wages Act 1936 before 21 Nov 2025, Code on Wages ss.17–18 after).
 * “Working days” (final settlement) need the holiday calendar: WP-32 counts them; the engine's
 * calendar cannot (see SIGNOFF engine gaps).
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import {
  BASELINE,
  CODES_IN_FORCE,
  IN,
  bool,
  count,
  formula,
  money,
  rate,
  seed,
  type Seeded,
} from './seed';

export const wagePaymentPack: PackDefinition = {
  key: 'wage_payment',
  label: 'Payment of wages',
  regimeAware: true,
  fields: [
    {
      name: 'pay_by_day',
      kind: 'count',
      label: 'Monthly wages paid before the end of this day of the next month',
    },
    {
      name: 'large_establishment_threshold',
      kind: 'count',
      label: 'Headcount from which the later day applies (0 = none)',
    },
    { name: 'large_establishment_pay_by_day', kind: 'count' },
    { name: 'final_settlement_working_days', kind: 'count' },
    {
      name: 'final_settlement_on_resignation',
      kind: 'boolean',
      label: 'The deadline also applies when the employee resigns',
    },
    { name: 'deduction_cap_share', kind: 'rate' },
    { name: 'deduction_cap_share_with_cooperative', kind: 'rate' },
    {
      name: 'coverage_wage_ceiling',
      kind: 'money',
      label: 'Applies to employees earning up to (0 = everyone)',
    },
    {
      name: 'max_deductions',
      kind: 'formula',
      result: 'money',
      variables: [
        { name: 'wages', type: 'money' },
        { name: 'includes_cooperative', type: 'boolean' },
      ],
    },
  ],
};

const MAX = formula(
  'round_down_rupee(wages * if(includes_cooperative, wage_payment.deduction_cap_share_with_cooperative, wage_payment.deduction_cap_share))',
);
const maxProv = prov(
  'assumed',
  ['catalogue'],
  'Formula only: wages × cap share, rounded down to the rupee (rounding is a WP-31 choice).',
);

export const wagePaymentVersions: Seeded[] = [
  seed({
    packKey: 'wage_payment',
    scope: IN,
    regime: 'old_act',
    effectiveFrom: BASELINE,
    changeNote: 'Payment of Wages Act 1936 ss.5, 7.',
    fields: {
      pay_by_day: [
        count('7'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm s.5(1): before the 7th day (fewer than 1,000 persons).',
        ),
      ],
      large_establishment_threshold: [
        count('1000'),
        prov('assumed', ['modelKnowledge'], 'Confirm 1,000 persons threshold.'),
      ],
      large_establishment_pay_by_day: [
        count('10'),
        prov('assumed', ['modelKnowledge'], 'Confirm before the 10th day for 1,000+ persons.'),
      ],
      final_settlement_working_days: [
        count('2'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm s.5(2): on termination by the employer, before the end of the second working day.',
        ),
      ],
      final_settlement_on_resignation: [
        bool(false),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm the PW Act deadline did not cover resignation (state S&E Acts may set one — not modelled).',
        ),
      ],
      deduction_cap_share: [
        rate('50'),
        prov('assumed', ['catalogue'], 'Confirm total deductions ≤ 50% of wages (s.7(3)).'),
      ],
      deduction_cap_share_with_cooperative: [
        rate('75'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm 75% where deductions include co-operative society payments.',
        ),
      ],
      coverage_wage_ceiling: [
        money('24000'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm the PW Act applied to wages up to ₹24,000 a month (2017 notification).',
        ),
      ],
      max_deductions: [MAX, maxProv],
    },
  }),
  seed({
    packKey: 'wage_payment',
    scope: IN,
    regime: 'new_code',
    effectiveFrom: CODES_IN_FORCE,
    changeNote:
      'Code on Wages s.17 (pay by 7th; full and final within 2 working days incl. resignation) and s.18 (50% cap).',
    fields: {
      pay_by_day: [
        count('7'),
        prov(
          'assumed',
          ['catalogue', 'ffTwoDays'],
          'Confirm s.17(1)(iii): monthly wages before the 7th day of the next month.',
        ),
      ],
      large_establishment_threshold: [
        count('0'),
        prov('assumed', ['catalogue'], 'Confirm the Code has no larger-establishment exception.'),
      ],
      large_establishment_pay_by_day: [
        count('7'),
        prov('assumed', ['catalogue'], 'Unused (no exception).'),
      ],
      final_settlement_working_days: [
        count('2'),
        prov(
          'secondary_only',
          ['ffTwoDays', 'catalogue'],
          'Confirm s.17(2): within two working days of removal, dismissal, retrenchment, resignation or closure.',
        ),
      ],
      final_settlement_on_resignation: [
        bool(true),
        prov(
          'secondary_only',
          ['ffTwoDays'],
          'Confirm resignation is covered and whether state rules can extend the period (one report says so).',
        ),
      ],
      deduction_cap_share: [
        rate('50'),
        prov('assumed', ['catalogue'], 'Confirm s.18(2): deductions ≤ 50% of wages.'),
      ],
      deduction_cap_share_with_cooperative: [
        rate('50'),
        prov('assumed', ['catalogue'], 'Confirm the Code has no higher co-operative cap.'),
      ],
      coverage_wage_ceiling: [
        money('0'),
        prov(
          'assumed',
          ['catalogue'],
          'Confirm wage payment provisions cover all employees (no wage ceiling).',
        ),
      ],
      max_deductions: [MAX, maxProv],
    },
  }),
];
