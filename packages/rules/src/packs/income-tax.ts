/**
 * `income_tax` — salary income tax for resident individuals, both tax regimes (new = default,
 * old = opt-out) in one version per tax year. The tax law (1961 Act / 2025 Act) is the `law`
 * field, so section and form references are data. The version is chosen by date: WP-32 passes
 * the payment date (law applied by payment date, per COMPLIANCE.md).
 *
 * `computation` components: standard_deduction, taxable_income (rounded to ₹10), base_tax,
 * rebate (with new-regime marginal relief), tax_after_rebate, surcharge (with marginal relief at
 * each band floor), cess, total_tax (rounded to ₹10). Inputs: `deductions` must already be
 * limited to what the chosen regime allows. Special-rate income (capital gains, 15% surcharge
 * cap) is out of scope for salary TDS.
 *
 * Salary fields added by WP-35 (HRA, allowances, perquisites, house property, deduction heads,
 * tax-year dates, regime rules, TDS rounding, section references) are in income-tax-salary.ts.
 *
 * Marginal relief needs the floor of the matched surcharge band: the engine has no “lower bound
 * of the matched slab row” function, so `*_surcharge_floor` duplicates the bands as a second slab
 * table (a test checks the two stay aligned).
 */
import type { FieldValue, PackDefinition } from '../model';
import { SALARY_TAX_FIELDS, salaryFields2025, salaryFields2026 } from './income-tax-salary';
import { prov, type FieldProvenance } from './provenance';
import {
  IN,
  bool,
  components,
  flatMoneySlabs,
  flatRateSlabs,
  money,
  progressiveSlabs,
  rate,
  seed,
  text,
  type Seeded,
} from './seed';

export const incomeTaxPack: PackDefinition = {
  key: 'income_tax',
  label: 'Income tax on salary',
  regimeAware: false,
  fields: [
    { name: 'law', kind: 'text', options: ['it_act_1961', 'it_act_2025'] },
    { name: 'tax_year', kind: 'text' },
    { name: 'new_regime_section', kind: 'text' },
    { name: 'rebate_section', kind: 'text' },
    { name: 'salary_tds_section', kind: 'text' },
    { name: 'new_slabs', kind: 'slabs', mode: 'progressive', basis: 'money', result: 'rate' },
    {
      name: 'old_slabs_below_60',
      kind: 'slabs',
      mode: 'progressive',
      basis: 'money',
      result: 'rate',
    },
    {
      name: 'old_slabs_60_to_79',
      kind: 'slabs',
      mode: 'progressive',
      basis: 'money',
      result: 'rate',
    },
    {
      name: 'old_slabs_80_plus',
      kind: 'slabs',
      mode: 'progressive',
      basis: 'money',
      result: 'rate',
    },
    { name: 'new_standard_deduction', kind: 'money' },
    { name: 'old_standard_deduction', kind: 'money' },
    { name: 'new_rebate_income_limit', kind: 'money' },
    { name: 'new_rebate_max', kind: 'money' },
    { name: 'new_rebate_marginal_relief', kind: 'boolean' },
    { name: 'old_rebate_income_limit', kind: 'money' },
    { name: 'old_rebate_max', kind: 'money' },
    { name: 'new_surcharge_rates', kind: 'slabs', mode: 'flat', basis: 'money', result: 'rate' },
    { name: 'new_surcharge_floor', kind: 'slabs', mode: 'flat', basis: 'money', result: 'money' },
    { name: 'old_surcharge_rates', kind: 'slabs', mode: 'flat', basis: 'money', result: 'rate' },
    { name: 'old_surcharge_floor', kind: 'slabs', mode: 'flat', basis: 'money', result: 'money' },
    { name: 'cess_rate', kind: 'rate' },
    { name: 'income_rounding_step', kind: 'money' },
    { name: 'tax_rounding_step', kind: 'money' },
    {
      name: 'computation',
      kind: 'components',
      variables: [
        { name: 'salary_income', type: 'money' },
        { name: 'other_income', type: 'money' },
        { name: 'deductions', type: 'money' },
        { name: 'tax_regime', type: 'text' },
        { name: 'age_band', type: 'text' },
        { name: 'is_resident', type: 'boolean' },
      ],
    },
    ...SALARY_TAX_FIELDS,
  ],
};

/** Slab tax on `basis` for the employee's regime and age band. */
const slabTax = (basis: string) =>
  `if(is_new, slab(income_tax.new_slabs, ${basis}), if(age_band == "80_plus", slab(income_tax.old_slabs_80_plus, ${basis}), if(age_band == "60_to_79", slab(income_tax.old_slabs_60_to_79, ${basis}), slab(income_tax.old_slabs_below_60, ${basis}))))`;

const COMPUTATION = components([
  {
    name: 'is_new',
    label: 'New (default) regime',
    result: 'boolean',
    formula: 'tax_regime == "new"',
  },
  {
    name: 'standard_deduction',
    label: 'Standard deduction',
    formula:
      'min(salary_income, if(is_new, income_tax.new_standard_deduction, income_tax.old_standard_deduction))',
  },
  {
    name: 'taxable_income',
    label: 'Total income (rounded to ₹10)',
    formula:
      'round_to(max(salary_income - standard_deduction + other_income - deductions, ₹0), income_tax.income_rounding_step, "nearest")',
  },
  {
    name: 'base_tax',
    label: 'Tax at slab rates',
    formula: `round_paise(${slabTax('taxable_income')})`,
  },
  {
    name: 'rebate_limit',
    label: 'Rebate income limit',
    formula: 'if(is_new, income_tax.new_rebate_income_limit, income_tax.old_rebate_income_limit)',
  },
  {
    name: 'rebate',
    label: 'Rebate (with marginal relief in the new regime)',
    formula:
      'if(not is_resident, ₹0, if(taxable_income <= rebate_limit, min(base_tax, if(is_new, income_tax.new_rebate_max, income_tax.old_rebate_max)), if(is_new and income_tax.new_rebate_marginal_relief, max(base_tax - (taxable_income - rebate_limit), ₹0), ₹0)))',
  },
  { name: 'tax_after_rebate', label: 'Tax after rebate', formula: 'base_tax - rebate' },
  {
    name: 'surcharge_rate',
    result: 'number',
    formula:
      'if(is_new, slab(income_tax.new_surcharge_rates, taxable_income), slab(income_tax.old_surcharge_rates, taxable_income))',
  },
  {
    name: 'surcharge_floor',
    label: 'Lower threshold of the surcharge band',
    formula:
      'if(is_new, slab(income_tax.new_surcharge_floor, taxable_income), slab(income_tax.old_surcharge_floor, taxable_income))',
  },
  {
    name: 'floor_rate',
    label: 'Surcharge rate at the band threshold',
    result: 'number',
    formula:
      'if(is_new, slab(income_tax.new_surcharge_rates, surcharge_floor), slab(income_tax.old_surcharge_rates, surcharge_floor))',
  },
  {
    name: 'tax_at_floor',
    label: 'Slab tax at the band threshold',
    formula: `round_paise(${slabTax('surcharge_floor')})`,
  },
  {
    name: 'surcharge',
    label: 'Surcharge (with marginal relief)',
    eligibility: 'surcharge_rate > 0',
    formula:
      'round_paise(min(tax_after_rebate * surcharge_rate, max(tax_at_floor + tax_at_floor * floor_rate + (taxable_income - surcharge_floor) - tax_after_rebate, ₹0)))',
  },
  {
    name: 'cess',
    label: 'Health and education cess',
    formula: 'round_paise((tax_after_rebate + surcharge) * income_tax.cess_rate)',
  },
  {
    name: 'total_tax',
    label: 'Tax for the year (rounded to ₹10)',
    formula:
      'round_to(tax_after_rebate + surcharge + cess, income_tax.tax_rounding_step, "nearest")',
  },
]);

type Fields = Record<string, readonly [FieldValue, FieldProvenance]>;

/** Values identical in the two seeded tax years (both supported by their own sources). */
function rates(p: (review: string, note?: string) => FieldProvenance, sd: FieldProvenance): Fields {
  return {
    new_slabs: [
      progressiveSlabs([
        ['400000', '0'],
        ['800000', '5'],
        ['1200000', '10'],
        ['1600000', '15'],
        ['2000000', '20'],
        ['2400000', '25'],
        [null, '30'],
      ]),
      p(
        'Confirm new-regime slabs: nil to ₹4 lakh, then 5/10/15/20/25% per ₹4 lakh, 30% above ₹24 lakh.',
      ),
    ],
    old_slabs_below_60: [
      progressiveSlabs([
        ['250000', '0'],
        ['500000', '5'],
        ['1000000', '20'],
        [null, '30'],
      ]),
      p(
        'Confirm old-regime slabs below 60: nil to ₹2.5 lakh, 5% to ₹5 lakh, 20% to ₹10 lakh, 30% above.',
      ),
    ],
    old_slabs_60_to_79: [
      progressiveSlabs([
        ['300000', '0'],
        ['500000', '5'],
        ['1000000', '20'],
        [null, '30'],
      ]),
      p('Confirm old-regime slabs 60–79: nil to ₹3 lakh.'),
    ],
    old_slabs_80_plus: [
      progressiveSlabs([
        ['500000', '0'],
        ['1000000', '20'],
        [null, '30'],
      ]),
      p('Confirm old-regime slabs 80+: nil to ₹5 lakh.'),
    ],
    new_standard_deduction: [money('75000'), sd],
    old_standard_deduction: [money('50000'), sd],
    new_rebate_income_limit: [money('1200000'), p('Confirm rebate limit ₹12 lakh (new regime).')],
    new_rebate_max: [money('60000'), p('Confirm rebate up to ₹60,000 (new regime).')],
    new_rebate_marginal_relief: [
      bool(true),
      p(
        'Confirm marginal relief: tax above the rebate limit never exceeds income above the limit (new regime).',
      ),
    ],
    old_rebate_income_limit: [money('500000'), p('Confirm rebate limit ₹5 lakh (old regime).')],
    old_rebate_max: [money('12500'), p('Confirm rebate up to ₹12,500 (old regime).')],
    new_surcharge_rates: [
      flatRateSlabs([
        ['5000000', '0'],
        ['10000000', '10'],
        ['20000000', '15'],
        [null, '25'],
      ]),
      p(
        'Confirm new-regime surcharge: 10% above ₹50 lakh, 15% above ₹1 crore, 25% above ₹2 crore (capped at 25%).',
      ),
    ],
    new_surcharge_floor: [
      flatMoneySlabs([
        ['5000000', '0'],
        ['10000000', '5000000'],
        ['20000000', '10000000'],
        [null, '20000000'],
      ]),
      p(
        'Derived: lower threshold of each new-regime surcharge band (must match new_surcharge_rates).',
      ),
    ],
    old_surcharge_rates: [
      flatRateSlabs([
        ['5000000', '0'],
        ['10000000', '10'],
        ['20000000', '15'],
        ['50000000', '25'],
        [null, '37'],
      ]),
      p(
        'Confirm old-regime surcharge: 10% / 15% / 25% / 37% above ₹50 lakh / ₹1 crore / ₹2 crore / ₹5 crore.',
      ),
    ],
    old_surcharge_floor: [
      flatMoneySlabs([
        ['5000000', '0'],
        ['10000000', '5000000'],
        ['20000000', '10000000'],
        ['50000000', '20000000'],
        [null, '50000000'],
      ]),
      p(
        'Derived: lower threshold of each old-regime surcharge band (must match old_surcharge_rates).',
      ),
    ],
    cess_rate: [rate('4'), p('Confirm 4% health and education cess on tax plus surcharge.')],
    income_rounding_step: [
      money('10'),
      prov(
        'assumed',
        ['modelKnowledge'],
        'Confirm total income is rounded to the nearest ₹10 (s.288A of the 1961 Act / its 2025-Act equivalent).',
      ),
    ],
    tax_rounding_step: [
      money('10'),
      prov(
        'assumed',
        ['modelKnowledge'],
        'Confirm tax payable is rounded to the nearest ₹10 (s.288B / 2025-Act equivalent).',
      ),
    ],
    computation: [
      COMPUTATION,
      prov(
        'assumed',
        ['itPortalAy2627', 'catalogue'],
        'Confirm the order: standard deduction → total income (₹10) → slab tax → rebate (with marginal relief) → surcharge with marginal relief → 4% cess → ₹10 rounding; rebate for residents only.',
      ),
    ],
  };
}

const portal = (review: string, note?: string) =>
  prov('primary_confirmed', ['itPortalAy2627'], review, note);
const act2025 = (review: string, note?: string) =>
  prov(
    'secondary_only',
    ['itTaxaj2627', 'itAct2025Pdf'],
    review,
    note ??
      'Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403.',
  );

export const incomeTaxVersions: Seeded[] = [
  seed({
    packKey: 'income_tax',
    scope: IN,
    effectiveFrom: '2025-04-01',
    effectiveTo: '2026-03-31',
    changeNote:
      'Tax year 2025-26 (FY 2025-26, AY 2026-27) under the Income-tax Act 1961 as amended by the Finance Act 2025.',
    fields: {
      law: [text('it_act_1961'), portal('Confirm.')],
      tax_year: [text('2025-26'), portal('Confirm.')],
      new_regime_section: [text('115BAC'), portal('Confirm.')],
      rebate_section: [text('87A'), portal('Confirm.')],
      salary_tds_section: [text('192'), prov('secondary_only', ['itForms2025'], 'Confirm.')],
      ...rates(
        portal,
        prov(
          'secondary_only',
          ['itAct2025Pdf', 'catalogue'],
          'Confirm standard deduction ₹75,000 (new regime) / ₹50,000 (old regime) under s.16(ia) for FY 2025-26.',
          'The e-filing portal page read does not state the standard deduction.',
        ),
      ),
      ...salaryFields2025(),
    },
  }),
  seed({
    packKey: 'income_tax',
    scope: IN,
    effectiveFrom: '2026-04-01',
    effectiveTo: '2027-03-31',
    changeNote:
      'Tax year 2026-27 under the Income-tax Act 2025 (in force 1 Apr 2026) as amended by the Finance Act 2026. Closed on 31 Mar 2027 so tax year 2027-28 must be seeded before use.',
    fields: {
      law: [text('it_act_2025'), act2025('Confirm.')],
      tax_year: [text('2026-27'), act2025('Confirm.')],
      new_regime_section: [
        text('202'),
        act2025('Confirm s.202 is the default (new) regime section.'),
      ],
      rebate_section: [
        text('156'),
        prov(
          'assumed',
          ['itTaxaj2627'],
          'Confirm the rebate section number in the 2025 Act.',
          'Sources disagree: one search summary says s.156, TAXAJ says the rebate sits in s.202.',
        ),
      ],
      salary_tds_section: [
        text('392'),
        prov('secondary_only', ['itForms2025', 'catalogue'], 'Confirm s.392 (salary TDS).'),
      ],
      ...rates(
        act2025,
        prov(
          'secondary_only',
          ['itAct2025Pdf', 'itTaxaj2627'],
          'Confirm standard deduction ₹75,000 where tax is computed under s.202(1), else ₹50,000.',
          'Read only as a search excerpt of the official Act PDF (403 on fetch).',
        ),
      ),
      ...salaryFields2026(),
    },
  }),
];
