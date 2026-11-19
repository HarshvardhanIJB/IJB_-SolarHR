/**
 * `esi` — Employees' State Insurance.
 *
 * Coverage continues to the end of a contribution period: once an employee is covered in a
 * period (Apr–Sep or Oct–Mar), they stay covered even if wages later exceed the ceiling. WP-32
 * keeps `covered_earlier_in_period` per employee per period (reset at each period start given by
 * `contribution_period`) and passes it in.
 */
import type { FieldValue, PackDefinition } from '../model';
import { prov, type FieldProvenance } from './provenance';
import {
  BASELINE,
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

export const esiPack: PackDefinition = {
  key: 'esi',
  label: "Employees' State Insurance",
  regimeAware: false,
  fields: [
    { name: 'employee_rate', kind: 'rate' },
    { name: 'employer_rate', kind: 'rate' },
    { name: 'wage_ceiling', kind: 'money', label: 'Coverage ceiling (monthly wage)' },
    { name: 'disability_wage_ceiling', kind: 'money' },
    {
      name: 'employee_exempt_daily_wage',
      kind: 'money',
      label: 'No employee share at or below this average daily wage',
    },
    {
      name: 'disability_employer_waiver',
      kind: 'boolean',
      label: 'Employer share waived for employees with disability',
    },
    { name: 'disability_employer_waiver_months', kind: 'count' },
    {
      name: 'period_one_start_month',
      kind: 'count',
      label: 'First contribution period starts (month)',
    },
    {
      name: 'period_two_start_month',
      kind: 'count',
      label: 'Second contribution period starts (month)',
    },
    {
      name: 'contribution_period',
      kind: 'formula',
      result: 'number',
      label: 'Contribution period (1 or 2) of a pay date',
      variables: [{ name: 'pay_date', type: 'date' }],
    },
    {
      name: 'contribution',
      kind: 'components',
      variables: [
        { name: 'esi_wage', type: 'money' },
        { name: 'coverage_wage', type: 'money' },
        { name: 'covered_earlier_in_period', type: 'boolean' },
        { name: 'is_disabled', type: 'boolean' },
        { name: 'within_disability_waiver', type: 'boolean' },
        { name: 'average_daily_wage', type: 'money' },
      ],
    },
  ],
};

const PERIOD = formula(
  'if(month(pay_date) >= esi.period_one_start_month and month(pay_date) < esi.period_two_start_month, 1, 2)',
);

const CONTRIBUTION = components([
  {
    name: 'ceiling',
    label: 'Coverage ceiling for this employee',
    formula: 'if(is_disabled, esi.disability_wage_ceiling, esi.wage_ceiling)',
  },
  {
    name: 'covered',
    label: 'Covered this month',
    result: 'boolean',
    formula: 'covered_earlier_in_period or coverage_wage <= ceiling',
  },
  {
    name: 'employee',
    label: 'Employee ESI',
    eligibility: 'covered and average_daily_wage > esi.employee_exempt_daily_wage',
    formula: 'round_up_rupee(esi_wage * esi.employee_rate)',
  },
  {
    name: 'employer',
    label: 'Employer ESI',
    eligibility:
      'covered and not (is_disabled and within_disability_waiver and esi.disability_employer_waiver)',
    formula: 'round_up_rupee(esi_wage * esi.employer_rate)',
  },
]);

function stable(
  rulesSource: FieldProvenance,
): Record<string, readonly [FieldValue, FieldProvenance]> {
  return {
    employee_rate: [rate('0.75'), rulesSource],
    employer_rate: [rate('3.25'), rulesSource],
    wage_ceiling: [
      money('21000'),
      prov(
        'secondary_only',
        ['esiStatus', 'catalogue'],
        'Confirm ₹21,000 coverage ceiling (MoLE FAQ 16 Mar 2026 per L&S says it remains; no Chapter IV ceiling notification found).',
      ),
    ],
    period_one_start_month: [
      count('4'),
      prov(
        'assumed',
        ['catalogue'],
        'Confirm contribution periods 1 Apr–30 Sep and 1 Oct–31 Mar still apply under the SS Code rules.',
      ),
    ],
    period_two_start_month: [count('10'), prov('assumed', ['catalogue'], 'As above.')],
    contribution_period: [
      PERIOD,
      prov(
        'assumed',
        ['catalogue'],
        'Formula only: maps a pay date to period 1 (Apr–Sep) or 2 (Oct–Mar).',
      ),
    ],
    contribution: [
      CONTRIBUTION,
      prov(
        'assumed',
        ['esiRule19', 'catalogue'],
        'Confirm: coverage continues to the end of the contribution period once covered; each share rounded up to the next rupee; employee share not deducted at or below the exempt daily wage.',
      ),
    ],
  };
}

export const esiVersions: Seeded[] = [
  seed({
    packKey: 'esi',
    scope: IN,
    effectiveFrom: BASELINE,
    effectiveTo: '2026-05-07',
    changeNote:
      'ESI Act 1948 / ESI (Central) Rules 1950 values (rates in force since 1 Jul 2019), continued after 21 Nov 2025 under the SS Code saving clause s.164(2)(b).',
    fields: {
      ...stable(
        prov(
          'secondary_only',
          ['esiStatus', 'catalogue'],
          'Confirm 0.75% employee / 3.25% employer for 1 Apr 2025 – 7 May 2026 (ESI (Central) Rules r.51 as amended 2019).',
        ),
      ),
      disability_wage_ceiling: [
        money('25000'),
        prov(
          'secondary_only',
          ['esiStatus'],
          'Confirm ₹25,000 ceiling for employees with disability (old ESI rules r.50).',
        ),
      ],
      employee_exempt_daily_wage: [
        money('176'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm employees with average daily wage up to ₹176 pay no employee share.',
        ),
      ],
      disability_employer_waiver: [
        bool(false),
        prov(
          'assumed',
          ['esiRule19'],
          'Confirm no employer-share waiver existed before the SS (Central) Rules 2026.',
        ),
      ],
      disability_employer_waiver_months: [count('0'), prov('assumed', ['esiRule19'], 'As above.')],
    },
  }),
  seed({
    packKey: 'esi',
    scope: IN,
    effectiveFrom: '2026-05-08',
    changeNote:
      'Social Security (Central) Rules 2026 (G.S.R. 344(E), 8 May 2026), r.19: same rates; employer share waived up to 3 years for employees with disability.',
    fields: {
      ...stable(
        prov(
          'secondary_only',
          ['esiRule19', 'esiStatus'],
          'Confirm r.19(1) SS (Central) Rules 2026: 0.75% employee, 3.25% employer, each rounded to the next higher rupee (rules PDF at prsindia.org could not be text-extracted).',
          'Taxmann attributes the rates to r.22, others to r.19 — confirm the rule number.',
        ),
      ),
      disability_wage_ceiling: [
        money('25000'),
        prov(
          'assumed',
          ['esiStatus'],
          'Confirm whether a separate ₹25,000 ceiling for employees with disability survives under the SS Code (L&S describe it as an old-rules provision).',
        ),
      ],
      employee_exempt_daily_wage: [
        money('176'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm the low-wage exemption (₹176/day) still applies under the SS (Central) Rules 2026; no source found.',
        ),
      ],
      disability_employer_waiver: [
        bool(true),
        prov(
          'secondary_only',
          ['esiRule19'],
          'Confirm employer share is waived for employees with disability (r.19 SS Rules).',
        ),
      ],
      disability_employer_waiver_months: [
        count('36'),
        prov(
          'secondary_only',
          ['esiRule19'],
          'Confirm the waiver period (up to three years from the contribution period of joining).',
        ),
      ],
    },
  }),
];
