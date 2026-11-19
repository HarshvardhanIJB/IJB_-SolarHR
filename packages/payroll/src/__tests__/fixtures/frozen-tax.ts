/**
 * ============================================================================================
 *  FROZEN, INVENTED INCOME-TAX VALUES FOR THE SALARY TAX GOLDEN TESTS (WP-35) — NOT STATUTORY.
 *  The new income_tax fields (HRA, allowances, perquisites, house property, deduction heads,
 *  tax-year dates, regime rules, TDS rounding) with made-up values, and COPIES of the pack
 *  formulas written here, so later corrections of the seeded statutory data or formulas cannot
 *  change the golden figures. Invented: HRA 8 % / 45 % / 35 % with "xcity" as the only metro
 *  (plus "ycity" from 2026-27), combined limit ₹1,20,000, health ₹20,000 (₹40,000 senior), employer
 *  NPS 9 % / 12 %, regime change accepted up to month 9 of the year, surcharge 8 % above ₹30 lakh
 *  and 12 % above ₹60 lakh (old regime: 20 % above ₹1.2 crore).
 * ============================================================================================
 */
import type { FieldValue } from '@solarhr/rules';

const paise = (rupees: string): string => String(BigInt(rupees) * 100n);
const money = (rupees: string): FieldValue => ({ kind: 'money', paise: paise(rupees) });
const rate = (percent: string): FieldValue => ({ kind: 'rate', percent });
const count = (value: string): FieldValue => ({ kind: 'count', value });
const text = (value: string): FieldValue => ({ kind: 'text', value });
const bool = (value: boolean): FieldValue => ({ kind: 'boolean', value });
const date = (value: string): FieldValue => ({ kind: 'date', value });
const lookup = (
  dimensions: string[],
  result: 'money' | 'text' | 'boolean',
  rows: [string[], string][],
  dflt?: string,
): FieldValue => ({
  kind: 'lookup',
  dimensions,
  result,
  rows: rows.map(([keys, value]) => ({ keys, value })),
  ...(dflt !== undefined ? { default: dflt } : {}),
});
type Comp = { name: string; formula: string; result?: 'money' | 'number' | 'boolean' };
const components = (list: Comp[]): FieldValue => ({ kind: 'components', components: list });

const HEADS = [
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
];

const HRA = components([
  { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
  {
    name: 'allowed',
    result: 'boolean',
    formula: 'rent_paid > ₹0 and (not is_new or income_tax.hra_exempt_new_regime)',
  },
  {
    name: 'city_share',
    result: 'number',
    formula:
      'if(lookup(income_tax.hra_city_class, city) == "metro", income_tax.hra_metro_share, income_tax.hra_other_share)',
  },
  { name: 'limb_received', formula: 'hra_received' },
  {
    name: 'limb_rent_excess',
    formula: 'max(rent_paid - round_paise(basic_salary * income_tax.hra_rent_excess_share), ₹0)',
  },
  { name: 'limb_salary_share', formula: 'round_paise(basic_salary * city_share)' },
  {
    name: 'exemption',
    formula: 'if(allowed, min(limb_received, limb_rent_excess, limb_salary_share), ₹0)',
  },
]);

const ALLOWANCES = components([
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
    formula:
      'if(allowed, min(education_allowance, round_paise(income_tax.children_education_monthly * eligible_children * months)), ₹0)',
  },
  {
    name: 'hostel_exempt',
    formula:
      'if(allowed, min(hostel_allowance, round_paise(income_tax.hostel_monthly * eligible_children * months)), ₹0)',
  },
  { name: 'total', formula: 'education_exempt + hostel_exempt' },
]);

const CAR = components([
  {
    name: 'monthly',
    formula:
      'lookup(income_tax.car_perquisite_values, cost_bearer, engine_band) + if(with_driver, income_tax.driver_perquisite_value, ₹0)',
  },
  { name: 'value', formula: 'round_paise(monthly * months)' },
]);

const SALARY = components([
  { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
  { name: 'gross', formula: 'gross_salary + perquisites + previous_employer_salary' },
  { name: 'exemptions', formula: 'hra_exemption + allowance_exemption' },
  {
    name: 'pt_allowed',
    formula: 'if(is_new and not income_tax.professional_tax_new_regime, ₹0, professional_tax)',
  },
  { name: 'net_salary', formula: 'max(gross - exemptions - pt_allowed, ₹0)' },
]);

const HOUSE = components([
  { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
  {
    name: 'interest_allowed',
    formula:
      'if(is_new and not income_tax.self_occupied_interest_new_regime, ₹0, min(self_occupied_interest, income_tax.self_occupied_interest_limit))',
  },
  { name: 'before_setoff', formula: 'let_out_income - interest_allowed' },
  {
    name: 'income',
    formula:
      'if(before_setoff >= ₹0, before_setoff, if(is_new and not income_tax.house_property_loss_setoff_new_regime, ₹0, max(before_setoff, -income_tax.house_property_loss_setoff_limit)))',
  },
]);

const DEDUCTIONS = components([
  { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
  { name: 'is_senior', result: 'boolean', formula: 'age_band != "below_60"' },
  ...HEADS.map((h) => ({
    name: `eligible_${h}`,
    formula: `if(is_new and not lookup(income_tax.new_regime_deduction_heads, "${h}"), ₹0, claim_${h})`,
  })),
  {
    name: 'combined_allowed',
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
    formula:
      'round_paise(basic_salary * if(is_new, income_tax.nps_employer_share_new, income_tax.nps_employer_share_old))',
  },
  { name: 'allowed_nps_employer', formula: 'min(eligible_nps_employer, nps_employer_limit)' },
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
  { name: 'total', formula: HEADS.map((h) => `allowed_${h}`).join(' + ') },
]);

const surcharge = (rows: [string | null, string][], result: 'rate' | 'money'): FieldValue => ({
  kind: 'slabs',
  mode: 'flat',
  basis: 'money',
  result,
  rows: rows.map(([upTo, value]) => ({
    upTo: upTo === null ? null : paise(upTo),
    value: result === 'money' ? paise(value) : value,
  })),
});

/** Invented surcharge bands (replace the frozen book's flat zero tables). */
export const FROZEN_SURCHARGE: Record<string, FieldValue> = {
  new_surcharge_rates: surcharge(
    [
      ['3000000', '0'],
      ['6000000', '8'],
      [null, '12'],
    ],
    'rate',
  ),
  new_surcharge_floor: surcharge(
    [
      ['3000000', '0'],
      ['6000000', '3000000'],
      [null, '6000000'],
    ],
    'money',
  ),
  old_surcharge_rates: surcharge(
    [
      ['3000000', '0'],
      ['6000000', '8'],
      ['12000000', '12'],
      [null, '20'],
    ],
    'rate',
  ),
  old_surcharge_floor: surcharge(
    [
      ['3000000', '0'],
      ['6000000', '3000000'],
      ['12000000', '6000000'],
      [null, '12000000'],
    ],
    'money',
  ),
};

/** Invented values for the WP-35 income_tax fields of one tax year. */
export function frozenSalaryTax(o: {
  start: string;
  end: string;
  law: '61' | '25';
}): Record<string, FieldValue> {
  const cities: [string[], string][] = [[['xcity'], 'metro']];
  if (o.law === '25') cities.push([['ycity'], 'metro']);
  return {
    tax_year_start: date(o.start),
    tax_year_end: date(o.end),
    default_regime: text('new'),
    regime_change_until_month: count('9'),
    regime_reference: text(`INV-REGIME-${o.law}`),
    hra_section: text(`INV-HRA-${o.law}`),
    standard_deduction_section: text(`INV-SD-${o.law}`),
    professional_tax_section: text(`INV-PT-${o.law}`),
    perquisite_section: text(`INV-PERQ-${o.law}`),
    allowance_exemption_section: text(`INV-ALW-${o.law}`),
    house_property_section: text(`INV-HP-${o.law}`),
    arrears_relief_section: text(`INV-REL-${o.law}`),
    deduction_sections: lookup(
      ['head'],
      'text',
      HEADS.map((h) => [[h], `INV-${h}-${o.law}`]),
    ),
    salary_categories: lookup(
      ['category'],
      'text',
      [
        [['basic'], 'basic_salary'],
        [['da'], 'basic_salary'],
        [['hra'], 'hra'],
      ],
      'other',
    ),
    hra_rent_excess_share: rate('8'),
    hra_metro_share: rate('45'),
    hra_other_share: rate('35'),
    hra_city_class: lookup(['city'], 'text', cities, 'other'),
    hra_exempt_new_regime: bool(false),
    hra_exemption: HRA,
    children_education_monthly: money('200'),
    hostel_monthly: money('500'),
    allowance_children_max: count('2'),
    allowance_exemptions_new_regime: bool(false),
    allowance_exemptions: ALLOWANCES,
    car_perquisite_values: lookup(['cost_bearer', 'engine_band'], 'money', [
      [['employer', 'small'], paise('2000')],
      [['employer', 'large'], paise('3000')],
      [['employee', 'small'], paise('800')],
      [['employee', 'large'], paise('1200')],
    ]),
    driver_perquisite_value: money('1000'),
    motor_car_perquisite: CAR,
    professional_tax_new_regime: bool(false),
    salary_income: SALARY,
    self_occupied_interest_limit: money('150000'),
    self_occupied_interest_new_regime: bool(false),
    house_property_loss_setoff_limit: money('100000'),
    house_property_loss_setoff_new_regime: bool(false),
    house_property: HOUSE,
    combined_investment_limit: money('120000'),
    nps_additional_limit: money('40000'),
    nps_employer_share_old: rate('9'),
    nps_employer_share_new: rate('12'),
    health_insurance_limit: money('20000'),
    health_insurance_senior_limit: money('40000'),
    deposit_interest_limit: money('8000'),
    deposit_interest_senior_limit: money('30000'),
    new_regime_deduction_heads: lookup(['head'], 'boolean', [[['nps_employer'], 'true']], 'false'),
    deductions: DEDUCTIONS,
    tds_period_rounding: { kind: 'formula', source: 'round_rupee(amount)' },
  };
}
