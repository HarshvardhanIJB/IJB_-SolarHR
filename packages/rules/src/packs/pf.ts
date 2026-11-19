/**
 * `pf` — Employees' Provident Fund, Pension (EPS) and Deposit-Linked Insurance (EDLI).
 *
 * WP-32 evaluates `contribution` per employee with `pf_wage` from wages_definition.bases, and
 * `admin_charges` once per establishment with the month's total EPF wages. For a month that
 * crosses a version boundary (17 Sep 2026), use `resolvePeriod` and apportion wages by days per
 * segment (EPFO FAQ Q7–Q11): evaluate per segment with that segment's wage, then add.
 */
import type { PackDefinition } from '../model';
import { prov, type FieldProvenance } from './provenance';
import { BASELINE, IN, components, count, formula, money, rate, seed, type Seeded } from './seed';

export const pfPack: PackDefinition = {
  key: 'pf',
  label: 'Provident fund (EPF, EPS, EDLI)',
  regimeAware: false,
  fields: [
    { name: 'employee_rate', kind: 'rate' },
    { name: 'employer_rate', kind: 'rate' },
    { name: 'eps_rate', kind: 'rate', label: 'Employer share diverted to EPS' },
    { name: 'wage_ceiling', kind: 'money', label: 'Statutory wage ceiling (coverage and EPS cap)' },
    { name: 'edli_rate', kind: 'rate' },
    { name: 'edli_wage_ceiling', kind: 'money' },
    { name: 'admin_rate', kind: 'rate', label: 'EPF administration charges' },
    {
      name: 'admin_minimum',
      kind: 'money',
      label: 'Minimum admin charges per establishment per month',
    },
    { name: 'eps_age_limit', kind: 'count', label: 'EPS contribution stops at this age' },
    {
      name: 'contribution',
      kind: 'components',
      label: 'Per-employee contributions',
      variables: [
        { name: 'pf_wage', type: 'money' },
        { name: 'restrict_to_ceiling', type: 'boolean' },
        { name: 'eps_member', type: 'boolean' },
        { name: 'age_years', type: 'number' },
      ],
    },
    {
      name: 'admin_charges',
      kind: 'formula',
      result: 'money',
      label: 'Establishment admin charges for the month',
      variables: [{ name: 'total_epf_wages', type: 'money' }],
    },
  ],
};

const CONTRIBUTION = components([
  {
    name: 'contribution_wage',
    label: 'Wage contributions are paid on',
    formula: 'if(restrict_to_ceiling, min(pf_wage, pf.wage_ceiling), pf_wage)',
  },
  {
    name: 'employee',
    label: 'Employee EPF contribution',
    formula: 'round_rupee(contribution_wage * pf.employee_rate)',
  },
  {
    name: 'employer_total',
    label: 'Employer contribution (EPF + EPS)',
    formula: 'round_rupee(contribution_wage * pf.employer_rate)',
  },
  {
    name: 'eps_wage',
    label: 'Pensionable wage',
    formula: 'if(eps_member and age_years < pf.eps_age_limit, min(pf_wage, pf.wage_ceiling), ₹0)',
  },
  { name: 'eps', label: 'Employer EPS (pension)', formula: 'round_rupee(eps_wage * pf.eps_rate)' },
  { name: 'employer_epf', label: 'Employer EPF', formula: 'employer_total - eps' },
  {
    name: 'edli',
    label: 'Employer EDLI',
    formula: 'round_rupee(min(pf_wage, pf.edli_wage_ceiling) * pf.edli_rate)',
  },
  {
    name: 'admin_share',
    label: 'Admin charges on this wage (before the establishment minimum)',
    formula: 'round_paise(contribution_wage * pf.admin_rate)',
  },
]);

const ADMIN = formula('max(round_rupee(total_epf_wages * pf.admin_rate), pf.admin_minimum)');

/** Fields unchanged across the three versions. */
function stable(): Record<string, readonly [ReturnType<typeof rate>, FieldProvenance]> {
  const rates = (review: string) =>
    prov(
      'secondary_only',
      ['pfFaq', 'catalogue'],
      review,
      'Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read.',
    );
  return {
    employee_rate: [
      rate('12'),
      rates('Confirm employee rate 12% (not the 10% rate for notified establishments).'),
    ],
    employer_rate: [rate('12'), rates('Confirm employer rate 12%.')],
    eps_rate: [
      rate('8.33'),
      rates('Confirm 8.33% of pensionable wage goes to EPS, the rest of 12% to EPF.'),
    ],
    edli_rate: [
      rate('0.5'),
      prov(
        'secondary_only',
        ['pfFaq', 'catalogue'],
        'Confirm EDLI 0.5% of wages up to the ceiling.',
      ),
    ],
    admin_rate: [
      rate('0.5'),
      prov(
        'secondary_only',
        ['pfFaq', 'catalogue'],
        'Confirm EPF admin charges 0.5% of EPF wages.',
      ),
    ],
    admin_minimum: [
      money('500'),
      prov(
        'assumed',
        ['catalogue'],
        'Confirm ₹500 minimum admin charges per establishment per month (and ₹75 where no contributing member — not modelled).',
      ),
    ],
    eps_age_limit: [
      count('58'),
      prov(
        'assumed',
        ['modelKnowledge'],
        'Confirm EPS contributions stop at 58 (whole 12% to EPF after).',
      ),
    ],
    contribution: [
      CONTRIBUTION,
      prov(
        'assumed',
        ['pfFaq', 'catalogue'],
        'Confirm: each contribution rounded to the nearest rupee; employer EPF = employer 12% minus EPS; EDLI on wage up to ceiling; contributions above the ceiling only when the employee is not restricted to it.',
        'EPFO FAQ Q21–Q22 (per KPMG): above ₹25,000 contributions may be restricted to the ceiling unless already paid on higher wages — input restrict_to_ceiling.',
      ),
    ],
    admin_charges: [
      ADMIN,
      prov(
        'assumed',
        ['catalogue'],
        'Confirm admin charges are computed on total EPF wages of the establishment and rounded to the rupee.',
      ),
    ],
  };
}

export const pfVersions: Seeded[] = [
  seed({
    packKey: 'pf',
    scope: IN,
    effectiveFrom: BASELINE,
    effectiveTo: '2026-05-28',
    changeNote:
      'EPF Act 1952 / Schemes, then the SS Code (in force 21 Nov 2025) with the ₹15,000 ceiling carried over until S.O. 2702(E).',
    fields: {
      ...stable(),
      wage_ceiling: [
        money('15000'),
        prov(
          'secondary_only',
          ['pfCeiling15000Code', 'catalogue'],
          'Confirm ₹15,000 ceiling for 1 Apr 2025 – 28 May 2026 (EPF Scheme para 2(f), in force since 1 Sep 2014) and how it applied between 21 Nov 2025 and 29 May 2026 under the SS Code.',
        ),
      ],
      edli_wage_ceiling: [
        money('15000'),
        prov(
          'secondary_only',
          ['pfFaq', 'catalogue'],
          'Confirm EDLI wage ceiling equals the PF ceiling (₹15,000).',
        ),
      ],
    },
  }),
  seed({
    packKey: 'pf',
    scope: IN,
    effectiveFrom: '2026-05-29',
    effectiveTo: '2026-09-16',
    changeNote:
      'S.O. 2702(E) of 29 May 2026 notifies ₹15,000 as the wage ceiling under SS Code s.2(89) (same amount, new legal basis).',
    fields: {
      ...stable(),
      wage_ceiling: [
        money('15000'),
        prov(
          'secondary_only',
          ['pfCeiling15000Code', 'pfGazette25000'],
          'Confirm S.O. 2702(E) dated 29 May 2026 and its effective date (gazette copy at egazette.gov.in/WriteReadData/2026/273002.pdf could not be opened: certificate error).',
          'S.O. 5109(E) (primary) cites S.O. 2702(E) dated 29 May 2026 as superseded.',
        ),
      ],
      edli_wage_ceiling: [
        money('15000'),
        prov(
          'secondary_only',
          ['pfFaq'],
          'Confirm EDLI wage ceiling equals the Chapter III wage ceiling.',
        ),
      ],
    },
  }),
  seed({
    packKey: 'pf',
    scope: IN,
    effectiveFrom: '2026-09-17',
    changeNote:
      'S.O. 5109(E) of 17 Sep 2026: wage ceiling ₹25,000 for Chapter III of the SS Code from publication; September 2026 apportioned 1–16 / 17–30.',
    fields: {
      ...stable(),
      wage_ceiling: [
        money('25000'),
        prov(
          'primary_confirmed',
          ['pfGazette25000', 'pfFoxMandal', 'pfFaq'],
          'Confirm ₹25,000 from 17 Sep 2026 against egazette.gov.in (the gazette page read was a copy hosted by a law firm).',
        ),
      ],
      edli_wage_ceiling: [
        money('25000'),
        prov(
          'secondary_only',
          ['pfFaq'],
          'Confirm EDLI contributions are now on wages up to ₹25,000 (max ₹125/month).',
          'KPMG: FAQ says EDLI follows the revised ceiling; maximum assurance stays ₹7 lakh.',
        ),
      ],
    },
  }),
];
