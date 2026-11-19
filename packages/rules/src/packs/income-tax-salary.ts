/**
 * Salary income-tax fields of the `income_tax` pack added by WP-35: tax-year dates, regime rules,
 * salary heads (HRA exemption, allowance exemptions, motor-car perquisite, professional tax),
 * house property, deduction heads with per-head and combined limits, TDS per-period rounding and
 * the section references under each law. Everything the salary tax calculator in
 * `@solarhr/payroll` needs that is a statutory value or a statutory formula lives here.
 *
 * Components fields (evaluated by the calculator, in this order):
 *   hra_exemption          tax_regime, hra_received, basic_salary, rent_paid, city
 *   allowance_exemptions   tax_regime, education_allowance, hostel_allowance, children, months
 *   motor_car_perquisite   cost_bearer, engine_band, with_driver, months
 *   salary_income          tax_regime, gross_salary, perquisites, previous_employer_salary,
 *                          hra_exemption, allowance_exemption, professional_tax
 *   house_property         tax_regime, self_occupied_interest, let_out_income
 *   deductions             tax_regime, age_band, parents_senior, basic_salary, claim_<head>…
 *   computation (WP-31)    standard deduction → rounding → slabs → rebate → surcharge → cess
 * Deduction heads are the `claim_<head>` variables of `deductions`; each has an `allowed_<head>`
 * output and a section reference in `deduction_sections`. Adding a head = a pack definition change.
 *
 * NOTHING HERE IS VERIFIED (see provenance and docs/compliance/SIGNOFF.md).
 */
import type { FieldSpec, FieldValue, LookupValue } from '../model';
import { paise } from './seed';
import { prov, type FieldProvenance } from './provenance';

/** Deduction heads (law-neutral names; sections per law in `deduction_sections`). */
export const DEDUCTION_HEADS = [
  'investments',
  'pension_fund',
  'nps_employee',
  'nps_additional',
  'nps_employer',
  'health_self',
  'health_parents',
  'education_loan_interest',
  'donations',
  'deposit_interest',
] as const;
export type DeductionHead = (typeof DEDUCTION_HEADS)[number];

const m = 'money' as const;
const t = 'text' as const;
const b = 'boolean' as const;
const n = 'number' as const;

export const SALARY_TAX_FIELDS: FieldSpec[] = [
  { name: 'tax_year_start', kind: 'date' },
  { name: 'tax_year_end', kind: 'date' },
  { name: 'default_regime', kind: 'text', options: ['new', 'old'] },
  {
    name: 'regime_change_until_month',
    kind: 'count',
    label:
      'Month of the tax year (1 = first) up to which a change of regime for TDS is accepted; 0 = no change during the year',
  },
  { name: 'regime_reference', kind: 'text' },
  { name: 'hra_section', kind: 'text' },
  { name: 'standard_deduction_section', kind: 'text' },
  { name: 'professional_tax_section', kind: 'text' },
  { name: 'perquisite_section', kind: 'text' },
  { name: 'allowance_exemption_section', kind: 'text' },
  { name: 'house_property_section', kind: 'text' },
  { name: 'arrears_relief_section', kind: 'text' },
  { name: 'deduction_sections', kind: 'lookup', dimensions: ['head'], result: 'text' },
  {
    name: 'salary_categories',
    kind: 'lookup',
    dimensions: ['category'],
    result: 'text',
    label:
      'Role of a wage category in the tax computation: basic_salary (salary for HRA and employer NPS limits), hra, other',
  },
  { name: 'hra_rent_excess_share', kind: 'rate' },
  { name: 'hra_metro_share', kind: 'rate' },
  { name: 'hra_other_share', kind: 'rate' },
  { name: 'hra_city_class', kind: 'lookup', dimensions: ['city'], result: 'text' },
  { name: 'hra_exempt_new_regime', kind: 'boolean' },
  {
    name: 'hra_exemption',
    kind: 'components',
    variables: [
      { name: 'tax_regime', type: t },
      { name: 'hra_received', type: m },
      { name: 'basic_salary', type: m },
      { name: 'rent_paid', type: m },
      { name: 'city', type: t },
    ],
  },
  { name: 'children_education_monthly', kind: 'money' },
  { name: 'hostel_monthly', kind: 'money' },
  { name: 'allowance_children_max', kind: 'count' },
  { name: 'allowance_exemptions_new_regime', kind: 'boolean' },
  {
    name: 'allowance_exemptions',
    kind: 'components',
    variables: [
      { name: 'tax_regime', type: t },
      { name: 'education_allowance', type: m },
      { name: 'hostel_allowance', type: m },
      { name: 'children', type: n },
      { name: 'months', type: n },
    ],
  },
  {
    name: 'car_perquisite_values',
    kind: 'lookup',
    dimensions: ['cost_bearer', 'engine_band'],
    result: 'money',
  },
  { name: 'driver_perquisite_value', kind: 'money' },
  {
    name: 'motor_car_perquisite',
    kind: 'components',
    variables: [
      { name: 'cost_bearer', type: t },
      { name: 'engine_band', type: t },
      { name: 'with_driver', type: b },
      { name: 'months', type: n },
    ],
  },
  { name: 'professional_tax_new_regime', kind: 'boolean' },
  {
    name: 'salary_income',
    kind: 'components',
    variables: [
      { name: 'tax_regime', type: t },
      { name: 'gross_salary', type: m },
      { name: 'perquisites', type: m },
      { name: 'previous_employer_salary', type: m },
      { name: 'hra_exemption', type: m },
      { name: 'allowance_exemption', type: m },
      { name: 'professional_tax', type: m },
    ],
  },
  { name: 'self_occupied_interest_limit', kind: 'money' },
  { name: 'self_occupied_interest_new_regime', kind: 'boolean' },
  { name: 'house_property_loss_setoff_limit', kind: 'money' },
  { name: 'house_property_loss_setoff_new_regime', kind: 'boolean' },
  {
    name: 'house_property',
    kind: 'components',
    variables: [
      { name: 'tax_regime', type: t },
      { name: 'self_occupied_interest', type: m },
      { name: 'let_out_income', type: m },
    ],
  },
  { name: 'combined_investment_limit', kind: 'money' },
  { name: 'nps_additional_limit', kind: 'money' },
  { name: 'nps_employer_share_old', kind: 'rate' },
  { name: 'nps_employer_share_new', kind: 'rate' },
  { name: 'health_insurance_limit', kind: 'money' },
  { name: 'health_insurance_senior_limit', kind: 'money' },
  { name: 'deposit_interest_limit', kind: 'money' },
  { name: 'deposit_interest_senior_limit', kind: 'money' },
  { name: 'new_regime_deduction_heads', kind: 'lookup', dimensions: ['head'], result: 'boolean' },
  {
    name: 'deductions',
    kind: 'components',
    variables: [
      { name: 'tax_regime', type: t },
      { name: 'age_band', type: t },
      { name: 'parents_senior', type: b },
      { name: 'basic_salary', type: m },
      ...DEDUCTION_HEADS.map((h) => ({ name: `claim_${h}`, type: m })),
    ],
  },
  {
    name: 'tds_period_rounding',
    kind: 'formula',
    result: 'money',
    variables: [{ name: 'amount', type: m }],
  },
];

// ------------------------------------------------------------------ formulas (statutory structure)

/** HRA: least of HRA received, rent above a share of salary, and a city-dependent share of salary. */
export const HRA_EXEMPTION: FieldValue = {
  kind: 'components',
  components: [
    { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
    {
      name: 'allowed',
      label: 'Exemption available (rent paid, regime allows it)',
      result: 'boolean',
      formula: 'rent_paid > ₹0 and (not is_new or income_tax.hra_exempt_new_regime)',
    },
    {
      name: 'city_share',
      label: 'Share of salary for the city class',
      result: 'number',
      formula:
        'if(lookup(income_tax.hra_city_class, city) == "metro", income_tax.hra_metro_share, income_tax.hra_other_share)',
    },
    { name: 'limb_received', label: 'HRA received', formula: 'hra_received' },
    {
      name: 'limb_rent_excess',
      label: 'Rent paid less a share of salary',
      formula: 'max(rent_paid - round_paise(basic_salary * income_tax.hra_rent_excess_share), ₹0)',
    },
    {
      name: 'limb_salary_share',
      label: 'Share of salary by city',
      formula: 'round_paise(basic_salary * city_share)',
    },
    {
      name: 'exemption',
      label: 'HRA exemption (least of the three)',
      formula: 'if(allowed, min(limb_received, limb_rent_excess, limb_salary_share), ₹0)',
    },
  ],
};

export const ALLOWANCE_EXEMPTIONS: FieldValue = {
  kind: 'components',
  components: [
    { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
    {
      name: 'allowed',
      result: 'boolean',
      formula: 'not is_new or income_tax.allowance_exemptions_new_regime',
    },
    {
      name: 'eligible_children',
      result: 'number',
      formula: 'min(children, income_tax.allowance_children_max)',
    },
    {
      name: 'education_exempt',
      label: 'Children education allowance exempt',
      formula:
        'if(allowed, min(education_allowance, round_paise(income_tax.children_education_monthly * eligible_children * months)), ₹0)',
    },
    {
      name: 'hostel_exempt',
      label: 'Hostel expenditure allowance exempt',
      formula:
        'if(allowed, min(hostel_allowance, round_paise(income_tax.hostel_monthly * eligible_children * months)), ₹0)',
    },
    { name: 'total', label: 'Allowances exempt', formula: 'education_exempt + hostel_exempt' },
  ],
};

export const MOTOR_CAR_PERQUISITE: FieldValue = {
  kind: 'components',
  components: [
    {
      name: 'monthly',
      label: 'Monthly value (car, plus driver if provided)',
      formula:
        'lookup(income_tax.car_perquisite_values, cost_bearer, engine_band) + if(with_driver, income_tax.driver_perquisite_value, ₹0)',
    },
    { name: 'value', label: 'Motor car perquisite', formula: 'round_paise(monthly * months)' },
  ],
};

export const SALARY_INCOME: FieldValue = {
  kind: 'components',
  components: [
    { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
    {
      name: 'gross',
      label: 'Gross salary (this employer, perquisites, previous employers)',
      formula: 'gross_salary + perquisites + previous_employer_salary',
    },
    {
      name: 'exemptions',
      label: 'Exempt allowances',
      formula: 'hra_exemption + allowance_exemption',
    },
    {
      name: 'pt_allowed',
      label: 'Professional tax (tax on employment)',
      formula: 'if(is_new and not income_tax.professional_tax_new_regime, ₹0, professional_tax)',
    },
    {
      name: 'net_salary',
      label: 'Salary before standard deduction',
      formula: 'max(gross - exemptions - pt_allowed, ₹0)',
    },
  ],
};

export const HOUSE_PROPERTY: FieldValue = {
  kind: 'components',
  components: [
    { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
    {
      name: 'interest_allowed',
      label: 'Interest on self-occupied property',
      formula:
        'if(is_new and not income_tax.self_occupied_interest_new_regime, ₹0, min(self_occupied_interest, income_tax.self_occupied_interest_limit))',
    },
    { name: 'before_setoff', formula: 'let_out_income - interest_allowed' },
    {
      name: 'income',
      label: 'Income from house property (loss limited for set-off)',
      formula:
        'if(before_setoff >= ₹0, before_setoff, if(is_new and not income_tax.house_property_loss_setoff_new_regime, ₹0, max(before_setoff, -income_tax.house_property_loss_setoff_limit)))',
    },
  ],
};

const eligible = (h: DeductionHead) => ({
  name: `eligible_${h}`,
  formula: `if(is_new and not lookup(income_tax.new_regime_deduction_heads, "${h}"), ₹0, claim_${h})`,
});

export const DEDUCTIONS: FieldValue = {
  kind: 'components',
  components: [
    { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
    { name: 'is_senior', result: 'boolean', formula: 'age_band != "below_60"' },
    ...DEDUCTION_HEADS.map(eligible),
    {
      name: 'combined_allowed',
      label: 'Combined limit (investments, pension fund, own NPS)',
      formula:
        'min(eligible_investments + eligible_pension_fund + eligible_nps_employee, income_tax.combined_investment_limit)',
    },
    { name: 'allowed_investments', formula: 'min(eligible_investments, combined_allowed)' },
    {
      name: 'allowed_pension_fund',
      formula: 'min(eligible_pension_fund, combined_allowed - allowed_investments)',
    },
    {
      name: 'allowed_nps_employee',
      formula: 'combined_allowed - allowed_investments - allowed_pension_fund',
    },
    {
      name: 'allowed_nps_additional',
      formula: 'min(eligible_nps_additional, income_tax.nps_additional_limit)',
    },
    {
      name: 'nps_employer_limit',
      label: 'Employer NPS limit (share of salary)',
      formula:
        'round_paise(basic_salary * if(is_new, income_tax.nps_employer_share_new, income_tax.nps_employer_share_old))',
    },
    {
      name: 'allowed_nps_employer',
      formula: 'min(eligible_nps_employer, nps_employer_limit)',
    },
    {
      name: 'allowed_health_self',
      formula:
        'min(eligible_health_self, if(is_senior, income_tax.health_insurance_senior_limit, income_tax.health_insurance_limit))',
    },
    {
      name: 'allowed_health_parents',
      formula:
        'min(eligible_health_parents, if(parents_senior, income_tax.health_insurance_senior_limit, income_tax.health_insurance_limit))',
    },
    { name: 'allowed_education_loan_interest', formula: 'eligible_education_loan_interest' },
    { name: 'allowed_donations', formula: 'eligible_donations' },
    {
      name: 'allowed_deposit_interest',
      formula:
        'min(eligible_deposit_interest, if(is_senior, income_tax.deposit_interest_senior_limit, income_tax.deposit_interest_limit))',
    },
    {
      name: 'total',
      label: 'Total deductions',
      formula: DEDUCTION_HEADS.map((h) => `allowed_${h}`).join(' + '),
    },
  ],
};

export const TDS_PERIOD_ROUNDING: FieldValue = { kind: 'formula', source: 'round_rupee(amount)' };

// ------------------------------------------------------------------ value helpers

type Fields = Record<string, readonly [FieldValue, FieldProvenance]>;

const money = (rupees: string): FieldValue => ({ kind: 'money', paise: paise(rupees) });
const rate = (percent: string): FieldValue => ({ kind: 'rate', percent });
const count = (value: string): FieldValue => ({ kind: 'count', value });
const text = (value: string): FieldValue => ({ kind: 'text', value });
const bool = (value: boolean): FieldValue => ({ kind: 'boolean', value });
const date = (value: string): FieldValue => ({ kind: 'date', value });
function lookup(
  dimensions: string[],
  result: LookupValue['result'],
  rows: [string[], string][],
  dflt?: string,
): FieldValue {
  return {
    kind: 'lookup',
    dimensions,
    result,
    rows: rows.map(([keys, value]) => ({ keys, value })),
    ...(dflt !== undefined ? { default: dflt } : {}),
  };
}

const assumed = (review: string, note?: string) =>
  prov('assumed', ['modelKnowledge'], review, note);
const bill = (review: string, note?: string) =>
  prov(
    'secondary_only',
    ['itBill2025Passed'],
    review,
    note ??
      'Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary.',
  );
const rules2026 = (review: string, note?: string) =>
  prov(
    'secondary_only',
    ['itRules2026Kpmg'],
    review,
    note ?? 'Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules.',
  );

/** Values the same in both seeded tax years. */
function common(
  limits: (review: string) => FieldProvenance,
  prescribed: (review: string) => FieldProvenance,
): Fields {
  return {
    hra_rent_excess_share: [
      rate('10'),
      prescribed('Confirm HRA limb: rent paid less 10% of salary.'),
    ],
    hra_metro_share: [rate('50'), prescribed('Confirm 50% of salary for the listed cities.')],
    hra_other_share: [rate('40'), prescribed('Confirm 40% of salary elsewhere.')],
    hra_exempt_new_regime: [
      bool(false),
      limits('Confirm HRA is not exempt in the new (default) regime.'),
    ],
    allowance_children_max: [
      count('2'),
      prescribed('Confirm children education / hostel allowance is for at most two children.'),
    ],
    allowance_exemptions_new_regime: [
      bool(false),
      limits('Confirm children education and hostel allowances are not exempt in the new regime.'),
    ],
    professional_tax_new_regime: [
      bool(false),
      limits('Confirm professional tax is not deductible from salary in the new regime.'),
    ],
    self_occupied_interest_limit: [
      money('200000'),
      limits('Confirm ₹2,00,000 limit on interest for self-occupied property.'),
    ],
    self_occupied_interest_new_regime: [
      bool(false),
      limits('Confirm no self-occupied interest deduction in the new regime.'),
    ],
    house_property_loss_setoff_limit: [
      money('200000'),
      limits('Confirm house-property loss set off against other heads up to ₹2,00,000.'),
    ],
    house_property_loss_setoff_new_regime: [
      bool(false),
      limits('Confirm no set-off of house-property loss against other heads in the new regime.'),
    ],
    combined_investment_limit: [
      money('150000'),
      limits(
        'Confirm combined ₹1,50,000 limit for investments, pension fund and own NPS contribution.',
      ),
    ],
    nps_additional_limit: [
      money('50000'),
      limits('Confirm additional ₹50,000 for own NPS contribution.'),
    ],
    nps_employer_share_old: [
      rate('10'),
      limits('Confirm employer NPS limit 10% of salary (non-government employer, old regime).'),
    ],
    nps_employer_share_new: [
      rate('14'),
      limits('Confirm employer NPS limit 14% of salary in the new regime.'),
    ],
    health_insurance_limit: [
      money('25000'),
      limits('Confirm ₹25,000 health insurance limit (self/family; parents separately).'),
    ],
    health_insurance_senior_limit: [
      money('50000'),
      limits('Confirm ₹50,000 where the insured person is a senior citizen.'),
    ],
    deposit_interest_limit: [
      money('10000'),
      limits('Confirm ₹10,000 savings-account interest deduction (non-senior).'),
    ],
    deposit_interest_senior_limit: [
      money('50000'),
      limits('Confirm ₹50,000 deposit interest deduction for senior citizens.'),
    ],
    new_regime_deduction_heads: [
      lookup(['head'], 'boolean', [[['nps_employer'], 'true']], 'false'),
      limits(
        'Confirm the only deduction head (of those modelled) allowed in the new regime is the employer NPS contribution.',
      ),
    ],
    salary_categories: [
      lookup(
        ['category'],
        'text',
        [
          [['basic'], 'basic_salary'],
          [['da'], 'basic_salary'],
          [['hra'], 'hra'],
        ],
        'other',
      ),
      prov(
        'assumed',
        ['modelKnowledge'],
        'Confirm “salary” for the HRA and employer-NPS limits = basic + DA. DA counts only where the terms of employment make it part of retirement benefits, and turnover-based commission also counts; neither distinction is visible from the wage category.',
      ),
    ],
    hra_exemption: [
      HRA_EXEMPTION,
      prov(
        'assumed',
        ['itBill2025Passed', 'modelKnowledge'],
        'Confirm HRA exemption = least of HRA received, rent − 10% of salary, 50%/40% of salary, for the months rent is paid, accommodation not owned. The calculator evaluates it per stretch of months with the same rent and city.',
      ),
    ],
    allowance_exemptions: [
      ALLOWANCE_EXEMPTIONS,
      assumed(
        'Confirm the allowance is exempt up to the monthly amount per child (at most two) for the months received, old regime only.',
      ),
    ],
    motor_car_perquisite: [
      MOTOR_CAR_PERQUISITE,
      assumed(
        'Confirm the flat monthly value for a car used partly for private purposes (by engine size and who bears running costs) plus the driver value. Cars used only for official or only for private purposes are not modelled (supply the value as a perquisite input).',
      ),
    ],
    salary_income: [
      SALARY_INCOME,
      assumed(
        'Confirm the order: gross salary (all employers) + perquisites − exempt allowances − professional tax (old regime) = salary before the standard deduction (applied in `computation`).',
      ),
    ],
    house_property: [
      HOUSE_PROPERTY,
      assumed(
        'Confirm: self-occupied interest limited (old regime only); loss set off against other income only up to the limit and never in the new regime. Salary TDS may be reduced only for a house-property loss.',
      ),
    ],
    deductions: [
      DEDUCTIONS,
      assumed(
        'Confirm per-head and combined limits and that the employee claim, not the employer, decides the split inside the combined limit. Donations are taken at the qualifying amount declared (fund-wise limits and the 10% cap are not modelled); deposit interest is savings-account interest below 60 and all deposit interest from 60.',
      ),
    ],
    tds_period_rounding: [
      TDS_PERIOD_ROUNDING,
      assumed(
        'Confirm each period’s TDS is rounded to the nearest rupee.',
        'The rounding provision read (s.516 of the 2025 Bill: “any amount payable … rounded off to the nearest multiple of ₹10”) may be read to apply to tax deducted; payroll practice rounds TDS to the rupee. The last period of the year always takes the exact remainder.',
      ),
    ],
  };
}

const deductionSections1961 = lookup(['head'], 'text', [
  [['investments'], '80C'],
  [['pension_fund'], '80CCC'],
  [['nps_employee'], '80CCD(1)'],
  [['nps_additional'], '80CCD(1B)'],
  [['nps_employer'], '80CCD(2)'],
  [['health_self'], '80D'],
  [['health_parents'], '80D'],
  [['education_loan_interest'], '80E'],
  [['donations'], '80G'],
  [['deposit_interest'], '80TTA / 80TTB'],
]);
const deductionSections2025 = lookup(['head'], 'text', [
  [['investments'], '123 (Schedule XV)'],
  [['pension_fund'], '123 (Schedule XV)'],
  [['nps_employee'], '123 (Schedule XV)'],
  [['nps_additional'], '124(3)'],
  [['nps_employer'], '124(1)–(2)'],
  [['health_self'], '126'],
  [['health_parents'], '126'],
  [['education_loan_interest'], '129'],
  [['donations'], '133'],
  [['deposit_interest'], '153'],
]);

const map = (review: string, note?: string) =>
  prov('secondary_only', ['itSectionMap'], review, note);

/** Tax year 2025-26 under the Income-tax Act 1961. */
export function salaryFields2025(): Fields {
  const portal = (review: string) =>
    prov(
      'secondary_only',
      ['itPortalAy2627'],
      review,
      'The e-filing page names AY 2026-27; the FY dates are the previous year under s.3.',
    );
  return {
    tax_year_start: [date('2025-04-01'), portal('Confirm FY 2025-26 starts 1 Apr 2025.')],
    tax_year_end: [date('2026-03-31'), portal('Confirm FY 2025-26 ends 31 Mar 2026.')],
    default_regime: [
      text('new'),
      prov(
        'secondary_only',
        ['itCircular2023'],
        'Confirm the new regime (s.115BAC(1A)) applies for TDS unless the employee intimates the old regime.',
      ),
    ],
    regime_change_until_month: [
      count('0'),
      prov(
        'assumed',
        ['itCircular2023'],
        'Decide whether an employee may change the regime intimated for TDS during the year, and up to which month (1 = April). Seeded 0 = no change during the year.',
        'Circular 04/2023 asks for the intimation each year; the summaries read do not say whether it may be revised mid-year. Section 192(3) lets the employer adjust for excess or shortfall within the year.',
      ),
    ],
    regime_reference: [
      text('s.115BAC(1A) / (6); CBDT Circular 04/2023'),
      prov('secondary_only', ['itCircular2023'], 'Confirm.'),
    ],
    hra_section: [text('10(13A), Rule 2A'), map('Confirm.')],
    standard_deduction_section: [text('16(ia)'), map('Confirm.')],
    professional_tax_section: [text('16(iii)'), assumed('Confirm.')],
    perquisite_section: [text('17(2)'), map('Confirm.')],
    allowance_exemption_section: [text('10(14)(ii), Rule 2BB'), assumed('Confirm.')],
    house_property_section: [text('24(b), 71(3A)'), map('Confirm (mapping lists 24 only).')],
    arrears_relief_section: [text('89'), map('Confirm.')],
    deduction_sections: [
      deductionSections1961,
      map('Confirm the 1961 Chapter VI-A section for each head; combined limit under 80CCE.'),
    ],
    hra_city_class: [
      lookup(
        ['city'],
        'text',
        [
          [['delhi'], 'metro'],
          [['mumbai'], 'metro'],
          [['kolkata'], 'metro'],
          [['chennai'], 'metro'],
        ],
        'other',
      ),
      rules2026(
        'Confirm the 50% cities under Rule 2A for FY 2025-26: Delhi, Mumbai, Kolkata, Chennai only.',
        'KPMG on the 2026 Rules lists the four cities added from 1 Apr 2026, implying these four before.',
      ),
    ],
    children_education_monthly: [
      money('100'),
      rules2026('Confirm ₹100 per child per month (Rule 2BB, FY 2025-26).'),
    ],
    hostel_monthly: [
      money('300'),
      rules2026('Confirm ₹300 per child per month (Rule 2BB, FY 2025-26).'),
    ],
    car_perquisite_values: [
      lookup(['cost_bearer', 'engine_band'], 'money', [
        [['employer', 'up_to_1600cc'], paise('1800')],
        [['employer', 'above_1600cc'], paise('2400')],
        [['employee', 'up_to_1600cc'], paise('600')],
        [['employee', 'above_1600cc'], paise('900')],
      ]),
      rules2026(
        'Confirm Rule 3 values for FY 2025-26: ₹1,800 / ₹2,400 a month when the employer meets running costs, ₹600 / ₹900 when the employee meets private-use costs.',
        'Values given by KPMG as the “old” 1962-Rules figures. Some secondary sources state ₹5,000 / ₹7,000 already for earlier years; resolve against Rule 3 as amended up to 31 Mar 2026.',
      ),
    ],
    driver_perquisite_value: [
      money('900'),
      rules2026('Confirm ₹900 a month for a driver (FY 2025-26).'),
    ],
    ...common(
      (review) =>
        assumed(
          review,
          'Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure.',
        ),
      (review) => assumed(review, 'Rule 2A / 2BB of the 1962 Rules not read in this session.'),
    ),
  };
}

/** Tax year 2026-27 under the Income-tax Act 2025. */
export function salaryFields2026(): Fields {
  return {
    tax_year_start: [date('2026-04-01'), bill('Confirm tax year 2026-27 starts 1 Apr 2026 (s.3).')],
    tax_year_end: [date('2027-03-31'), bill('Confirm tax year 2026-27 ends 31 Mar 2027 (s.3).')],
    default_regime: [
      text('new'),
      bill('Confirm s.202(1) applies unless the option under s.202(4) is exercised.'),
    ],
    regime_change_until_month: [
      count('0'),
      prov(
        'assumed',
        ['itCircular2023', 'itBill2025Passed'],
        'Decide whether a change of regime for TDS is accepted during the year and up to which month (1 = April). Seeded 0 = no change.',
        'No 2025-Act circular on employee intimation located; Circular 04/2023 was issued under the 1961 Act. s.392(5)(c) lets the employer adjust for excess or shortfall within the year.',
      ),
    ],
    regime_reference: [
      text('s.202(1) / 202(4)'),
      bill('Confirm, and name the CBDT instruction on intimation under the 2025 Act if any.'),
    ],
    hra_section: [
      text('Schedule III Sl. No. 11 (s.11)'),
      bill('Confirm, and the rule that prescribes the limits (secondary sources: rule 279).'),
    ],
    standard_deduction_section: [text('19(1) Table Sl. No. 2'), bill('Confirm.')],
    professional_tax_section: [text('19(1) Table Sl. No. 1'), bill('Confirm.')],
    perquisite_section: [text('17'), bill('Confirm.')],
    allowance_exemption_section: [
      text('Schedule III Sl. No. 13 (s.11)'),
      prov(
        'assumed',
        ['itBill2025Passed'],
        'Confirm children education / hostel allowance falls under Sl. No. 13 (allowances for personal expenses, as prescribed).',
      ),
    ],
    house_property_section: [text('22(2), 109(1)(b)'), bill('Confirm.')],
    arrears_relief_section: [text('157'), bill('Confirm.')],
    deduction_sections: [
      deductionSections2025,
      prov(
        'secondary_only',
        ['itBill2025Passed', 'itSectionMap'],
        'Confirm each head’s 2025-Act section.',
        'Own NPS contribution within the combined limit inferred from s.124(6) (“paragraph 1(y) of Schedule XV”); the concordance read maps 80CCD to 124 generally. Sources disagree on 80CCC/80CCD(1).',
      ),
    ],
    hra_city_class: [
      lookup(
        ['city'],
        'text',
        [
          [['ahmedabad'], 'metro'],
          [['bengaluru'], 'metro'],
          [['chennai'], 'metro'],
          [['delhi'], 'metro'],
          [['hyderabad'], 'metro'],
          [['kolkata'], 'metro'],
          [['mumbai'], 'metro'],
          [['pune'], 'metro'],
        ],
        'other',
      ),
      rules2026(
        'Confirm the 50% cities from 1 Apr 2026: Delhi, Mumbai, Kolkata, Chennai, Ahmedabad, Bengaluru, Hyderabad, Pune; and whether “Delhi” means NCT of Delhi or the city only.',
        'Secondary sources attribute the list to rule 279 of the Income-tax Rules 2026; some called it a draft.',
      ),
    ],
    children_education_monthly: [
      money('3000'),
      rules2026('Confirm ₹3,000 per child per month from 1 Apr 2026.'),
    ],
    hostel_monthly: [money('9000'), rules2026('Confirm ₹9,000 per child per month.')],
    car_perquisite_values: [
      lookup(['cost_bearer', 'engine_band'], 'money', [
        [['employer', 'up_to_1600cc'], paise('5000')],
        [['employer', 'above_1600cc'], paise('7000')],
        [['employee', 'up_to_1600cc'], paise('2000')],
        [['employee', 'above_1600cc'], paise('3000')],
      ]),
      rules2026(
        'Confirm ₹5,000 / ₹7,000 a month (employer meets running costs; electric cars in the lower band) and ₹2,000 / ₹3,000 (employee meets private-use costs).',
      ),
    ],
    driver_perquisite_value: [money('3000'), rules2026('Confirm ₹3,000 a month for a driver.')],
    ...common(
      (review) => bill(review),
      (review) =>
        prov(
          'assumed',
          ['itRules2026Kpmg'],
          review,
          'Prescribed by the Income-tax Rules 2026 (not read); KPMG mentions the city list and allowance amounts but not these shares or the child limit.',
        ),
    ),
  };
}
