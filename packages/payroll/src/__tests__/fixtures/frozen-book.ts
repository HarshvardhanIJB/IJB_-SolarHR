/**
 * ============================================================================================
 *  FROZEN, INVENTED RULE BOOK FOR PAYROLL GOLDEN TESTS — NOT STATUTORY VALUES.
 *  Same pack SHAPES as the WP-31 statutory packs (imported, so a shape change is caught), but
 *  every value and formula below is written here and made up: rates such as PF 10 %, ESI 1 % /
 *  3 %, a PF ceiling of ₹14,000 → ₹22,000 on 17 Sep 2026, invented states XA / XB, invented tax
 *  slabs. Later corrections to the statutory data cannot change the golden figures.
 * ============================================================================================
 */
import { RuleBook, type FieldValue, type RuleVersion, type Scope } from '@solarhr/rules';
import { STATUTORY_PACKS } from '@solarhr/rules/packs';
import { FROZEN_SURCHARGE, frozenSalaryTax } from './frozen-tax';

const IN: Scope = { country: 'IN' };
const XA: Scope = { country: 'IN', state: 'XA' };
const XB: Scope = { country: 'IN', state: 'XB' };
const START = '2025-04-01';

/** Rupees (integer or with paise) → paise string. */
export const p = (rupees: string): string => {
  const [i = '0', f = ''] = rupees.split('.');
  return String(BigInt(i) * 100n + BigInt((f + '00').slice(0, 2)));
};
const money = (rupees: string): FieldValue => ({ kind: 'money', paise: p(rupees) });
const rate = (percent: string): FieldValue => ({ kind: 'rate', percent });
const count = (value: string): FieldValue => ({ kind: 'count', value });
const text = (value: string): FieldValue => ({ kind: 'text', value });
const bool = (value: boolean): FieldValue => ({ kind: 'boolean', value });
const formula = (source: string): FieldValue => ({ kind: 'formula', source });
type Comp = {
  name: string;
  formula: string;
  eligibility?: string;
  result?: 'money' | 'number' | 'boolean';
};
const components = (list: Comp[]): FieldValue => ({ kind: 'components', components: list });
const flatMoney = (rows: [string | null, string, Record<number, string>?][]): FieldValue => ({
  kind: 'slabs',
  mode: 'flat',
  basis: 'money',
  result: 'money',
  rows: rows.map(([upTo, value, months]) => ({
    upTo: upTo === null ? null : p(upTo),
    value: p(value),
    ...(months
      ? {
          monthOverrides: Object.entries(months).map(([m, v]) => ({
            month: Number(m),
            value: p(v),
          })),
        }
      : {}),
  })),
});
const flatRate = (rows: [string | null, string][]): FieldValue => ({
  kind: 'slabs',
  mode: 'flat',
  basis: 'money',
  result: 'rate',
  rows: rows.map(([upTo, value]) => ({ upTo: upTo === null ? null : p(upTo), value })),
});
const progressive = (rows: [string | null, string][]): FieldValue => ({
  kind: 'slabs',
  mode: 'progressive',
  basis: 'money',
  result: 'rate',
  rows: rows.map(([upTo, value]) => ({ upTo: upTo === null ? null : p(upTo), value })),
});

function v(
  id: string,
  packKey: string,
  values: Record<string, FieldValue>,
  extra: Partial<RuleVersion> = {},
): RuleVersion {
  return {
    id,
    packKey,
    effectiveFrom: START,
    scope: IN,
    status: 'approved',
    verified: true,
    source: 'INVENTED payroll test fixture — not a statutory value',
    changeNote: 'Invented for WP-32 golden tests.',
    values,
    ...extra,
  };
}

// ------------------------------------------------------------------ wages_definition (new_code)

const BASES = components([
  { name: 'basic_da', formula: 'basic + da + retaining_allowance' },
  {
    name: 'excluded_total',
    formula:
      'statutory_bonus + other_excluded + employer_contributions + conveyance + special_expenses + hra + overtime + commission',
  },
  { name: 'total_remuneration', formula: 'basic_da + other_allowances + excluded_total' },
  {
    name: 'add_back',
    formula:
      'round_paise(max(excluded_total - total_remuneration * wages_definition.exclusion_cap_share, ₹0))',
  },
  { name: 'code_wages', formula: 'basic_da + other_allowances + add_back' },
  { name: 'pf_wage', formula: 'code_wages' },
  { name: 'esi_wage', formula: 'code_wages' },
  { name: 'esi_coverage_wage', formula: 'code_wages' },
  { name: 'bonus_wage', formula: 'code_wages' },
  { name: 'gratuity_wage', formula: 'code_wages' },
  { name: 'ordinary_rate_wage', formula: 'code_wages' },
  {
    name: 'basic_da_share',
    result: 'number',
    formula: 'if(total_remuneration > ₹0, basic_da / total_remuneration, 0)',
  },
]);

// ------------------------------------------------------------------ pf

const PF_CONTRIBUTION = components([
  {
    name: 'contribution_wage',
    formula: 'if(restrict_to_ceiling, min(pf_wage, pf.wage_ceiling), pf_wage)',
  },
  { name: 'employee', formula: 'round_rupee(contribution_wage * pf.employee_rate)' },
  { name: 'employer_total', formula: 'round_rupee(contribution_wage * pf.employer_rate)' },
  {
    name: 'eps_wage',
    formula: 'if(eps_member and age_years < pf.eps_age_limit, min(pf_wage, pf.wage_ceiling), ₹0)',
  },
  { name: 'eps', formula: 'round_rupee(eps_wage * pf.eps_rate)' },
  { name: 'employer_epf', formula: 'employer_total - eps' },
  { name: 'edli', formula: 'round_rupee(min(pf_wage, pf.edli_wage_ceiling) * pf.edli_rate)' },
  { name: 'admin_share', formula: 'round_paise(contribution_wage * pf.admin_rate)' },
]);
const pfValues = (ceiling: string): Record<string, FieldValue> => ({
  employee_rate: rate('10'),
  employer_rate: rate('10'),
  eps_rate: rate('7.5'),
  wage_ceiling: money(ceiling),
  edli_rate: rate('0.4'),
  edli_wage_ceiling: money(ceiling),
  admin_rate: rate('0.6'),
  admin_minimum: money('300'),
  eps_age_limit: count('60'),
  contribution: PF_CONTRIBUTION,
  admin_charges: formula('max(round_rupee(total_epf_wages * pf.admin_rate), pf.admin_minimum)'),
});

// ------------------------------------------------------------------ esi

const ESI_CONTRIBUTION = components([
  { name: 'ceiling', formula: 'if(is_disabled, esi.disability_wage_ceiling, esi.wage_ceiling)' },
  {
    name: 'covered',
    result: 'boolean',
    formula: 'covered_earlier_in_period or coverage_wage <= ceiling',
  },
  {
    name: 'employee',
    eligibility: 'covered and average_daily_wage > esi.employee_exempt_daily_wage',
    formula: 'round_up_rupee(esi_wage * esi.employee_rate)',
  },
  {
    name: 'employer',
    eligibility:
      'covered and not (is_disabled and within_disability_waiver and esi.disability_employer_waiver)',
    formula: 'round_up_rupee(esi_wage * esi.employer_rate)',
  },
]);

// ------------------------------------------------------------------ professional tax, lwf, minimum wage

const PT_AMOUNT = formula(
  'if(not professional_tax.levied or exempt, ₹0, if(is_woman, slab(professional_tax.slabs_women, basis_amount), slab(professional_tax.slabs_general, basis_amount)))',
);
const LWF_CONTRIBUTION = components([
  { name: 'employee', eligibility: 'lwf.applies and applicable', formula: 'lwf.employee_amount' },
  { name: 'employer', eligibility: 'lwf.applies and applicable', formula: 'lwf.employer_amount' },
]);
const minimumWage = (skilled: string): Record<string, FieldValue> => ({
  monthly_rate: {
    kind: 'lookup',
    dimensions: ['zone', 'skill'],
    result: 'money',
    rows: [
      { keys: ['z1', 'skilled'], value: p(skilled) },
      { keys: ['z1', 'unskilled'], value: p('9000') },
    ],
  },
  zones: text('z1 = invented zone'),
  meets_minimum: formula('monthly_wage >= lookup(minimum_wage.monthly_rate, zone, skill)'),
});

// ------------------------------------------------------------------ income tax

const slabTax = (basis: string) =>
  `if(is_new, slab(income_tax.new_slabs, ${basis}), if(age_band == "80_plus", slab(income_tax.old_slabs_80_plus, ${basis}), if(age_band == "60_to_79", slab(income_tax.old_slabs_60_to_79, ${basis}), slab(income_tax.old_slabs_below_60, ${basis}))))`;
const TAX = components([
  { name: 'is_new', result: 'boolean', formula: 'tax_regime == "new"' },
  {
    name: 'standard_deduction',
    formula:
      'min(salary_income, if(is_new, income_tax.new_standard_deduction, income_tax.old_standard_deduction))',
  },
  {
    name: 'taxable_income',
    formula:
      'round_to(max(salary_income - standard_deduction + other_income - deductions, ₹0), income_tax.income_rounding_step, "nearest")',
  },
  { name: 'base_tax', formula: `round_paise(${slabTax('taxable_income')})` },
  {
    name: 'rebate_limit',
    formula: 'if(is_new, income_tax.new_rebate_income_limit, income_tax.old_rebate_income_limit)',
  },
  {
    name: 'rebate',
    formula:
      'if(not is_resident, ₹0, if(taxable_income <= rebate_limit, min(base_tax, if(is_new, income_tax.new_rebate_max, income_tax.old_rebate_max)), if(is_new and income_tax.new_rebate_marginal_relief, max(base_tax - (taxable_income - rebate_limit), ₹0), ₹0)))',
  },
  { name: 'tax_after_rebate', formula: 'base_tax - rebate' },
  {
    name: 'surcharge_rate',
    result: 'number',
    formula:
      'if(is_new, slab(income_tax.new_surcharge_rates, taxable_income), slab(income_tax.old_surcharge_rates, taxable_income))',
  },
  {
    name: 'surcharge_floor',
    formula:
      'if(is_new, slab(income_tax.new_surcharge_floor, taxable_income), slab(income_tax.old_surcharge_floor, taxable_income))',
  },
  {
    name: 'floor_rate',
    result: 'number',
    formula:
      'if(is_new, slab(income_tax.new_surcharge_rates, surcharge_floor), slab(income_tax.old_surcharge_rates, surcharge_floor))',
  },
  { name: 'tax_at_floor', formula: `round_paise(${slabTax('surcharge_floor')})` },
  {
    name: 'surcharge',
    eligibility: 'surcharge_rate > 0',
    formula:
      'round_paise(min(tax_after_rebate * surcharge_rate, max(tax_at_floor + tax_at_floor * floor_rate + (taxable_income - surcharge_floor) - tax_after_rebate, ₹0)))',
  },
  { name: 'cess', formula: 'round_paise((tax_after_rebate + surcharge) * income_tax.cess_rate)' },
  {
    name: 'total_tax',
    formula:
      'round_to(tax_after_rebate + surcharge + cess, income_tax.tax_rounding_step, "nearest")',
  },
]);
const OLD_SLABS = progressive([
  ['250000', '0'],
  ['500000', '5'],
  ['1000000', '20'],
  [null, '30'],
]);
const taxValues = (o: {
  law: string;
  year: string;
  newSlabs: FieldValue;
  newStd: string;
  newRebateLimit: string;
  newRebateMax: string;
  start: string;
  end: string;
}): Record<string, FieldValue> => ({
  law: text(o.law),
  tax_year: text(o.year),
  new_regime_section: text('invented-new'),
  rebate_section: text('invented-rebate'),
  salary_tds_section: text(o.law === 'it_act_1961' ? 'S-INV-61' : 'S-INV-25'),
  new_slabs: o.newSlabs,
  old_slabs_below_60: OLD_SLABS,
  old_slabs_60_to_79: OLD_SLABS,
  old_slabs_80_plus: OLD_SLABS,
  new_standard_deduction: money(o.newStd),
  old_standard_deduction: money('40000'),
  new_rebate_income_limit: money(o.newRebateLimit),
  new_rebate_max: money(o.newRebateMax),
  new_rebate_marginal_relief: bool(true),
  old_rebate_income_limit: money('400000'),
  old_rebate_max: money('7500'),
  new_surcharge_rates: flatRate([[null, '0']]),
  new_surcharge_floor: flatMoney([[null, '0']]),
  old_surcharge_rates: flatRate([[null, '0']]),
  old_surcharge_floor: flatMoney([[null, '0']]),
  cess_rate: rate('5'),
  income_rounding_step: money('10'),
  tax_rounding_step: money('10'),
  computation: TAX,
  // WP-35: invented surcharge bands (all earlier golden incomes are far below them) and the
  // salary tax fields (fixtures/frozen-tax.ts).
  ...FROZEN_SURCHARGE,
  ...frozenSalaryTax({ start: o.start, end: o.end, law: o.law === 'it_act_1961' ? '61' : '25' }),
});

// ------------------------------------------------------------------ wage payment

const wagePayment: Record<string, FieldValue> = {
  pay_by_day: count('7'),
  large_establishment_threshold: count('0'),
  large_establishment_pay_by_day: count('7'),
  final_settlement_working_days: count('2'),
  final_settlement_on_resignation: bool(true),
  deduction_cap_share: rate('50'),
  deduction_cap_share_with_cooperative: rate('60'),
  // Invented: the cap protects only employees with wages up to ₹30,000.
  coverage_wage_ceiling: money('30000'),
  max_deductions: formula(
    'round_down_rupee(wages * if(includes_cooperative, wage_payment.deduction_cap_share_with_cooperative, wage_payment.deduction_cap_share))',
  ),
};

export const FROZEN_VERSIONS: RuleVersion[] = [
  v('t.wages_definition:regime', 'wages_definition:regime', { regime: text('new_code') }),
  v(
    't.wages_definition',
    'wages_definition',
    {
      exclusion_cap_share: rate('40'),
      pf_includes_other_allowances: bool(true),
      bases: BASES,
    },
    { regime: 'new_code' },
  ),
  v('t.pf.1', 'pf', pfValues('14000'), { effectiveTo: '2026-09-16' }),
  v('t.pf.2', 'pf', pfValues('22000'), { effectiveFrom: '2026-09-17' }),
  v('t.esi', 'esi', {
    employee_rate: rate('1'),
    employer_rate: rate('3'),
    wage_ceiling: money('20000'),
    disability_wage_ceiling: money('24000'),
    employee_exempt_daily_wage: money('150'),
    disability_employer_waiver: bool(false),
    disability_employer_waiver_months: count('0'),
    period_one_start_month: count('4'),
    period_two_start_month: count('10'),
    contribution_period: formula(
      'if(month(pay_date) >= esi.period_one_start_month and month(pay_date) < esi.period_two_start_month, 1, 2)',
    ),
    contribution: ESI_CONTRIBUTION,
  }),
  v(
    't.pt.XA',
    'professional_tax',
    {
      levied: bool(true),
      basis_period: text('month'),
      slabs_general: flatMoney([
        ['10000', '0'],
        ['20000', '150'],
        [null, '250', { 2: '350' }],
      ]),
      slabs_women: flatMoney([
        ['30000', '0'],
        [null, '250', { 2: '350' }],
      ]),
      annual_cap: money('2600'),
      exemptions: text('Invented.'),
      due: {
        kind: 'calendar',
        entries: [
          { id: 'deduction', label: 'Deduct', day: 'last', monthOffset: 0 },
          { id: 'payment', label: 'Pay', day: 15, monthOffset: 1 },
        ],
      },
      amount: PT_AMOUNT,
    },
    { scope: XA },
  ),
  v(
    't.pt.XB',
    'professional_tax',
    {
      levied: bool(false),
      basis_period: text('month'),
      slabs_general: flatMoney([[null, '0']]),
      slabs_women: flatMoney([[null, '0']]),
      annual_cap: money('2600'),
      exemptions: text('Not levied.'),
      due: { kind: 'calendar', entries: [] },
      amount: PT_AMOUNT,
    },
    { scope: XB },
  ),
  v(
    't.lwf.XA',
    'lwf',
    {
      applies: bool(true),
      frequency: text('half_yearly'),
      employee_amount: money('20'),
      employer_amount: money('60'),
      coverage: text('Invented.'),
      due: {
        kind: 'calendar',
        entries: [
          { id: 'deduction', label: 'Deduct', months: [6, 12], day: 'last', monthOffset: 0 },
          { id: 'payment', label: 'Pay', months: [6, 12], day: 15, monthOffset: 1 },
        ],
      },
      contribution: LWF_CONTRIBUTION,
    },
    { scope: XA },
  ),
  v(
    't.lwf.XB',
    'lwf',
    {
      applies: bool(false),
      frequency: text('none'),
      employee_amount: money('0'),
      employer_amount: money('0'),
      coverage: text('Not levied.'),
      due: { kind: 'calendar', entries: [] },
      contribution: LWF_CONTRIBUTION,
    },
    { scope: XB },
  ),
  v('t.mw.XA', 'minimum_wage', minimumWage('12000'), { scope: XA }),
  v('t.mw.XB', 'minimum_wage', minimumWage('11000'), { scope: XB }),
  v(
    't.it.2025',
    'income_tax',
    taxValues({
      law: 'it_act_1961',
      year: '2025-26',
      newSlabs: progressive([
        ['300000', '0'],
        ['700000', '10'],
        [null, '20'],
      ]),
      newStd: '60000',
      newRebateLimit: '500000',
      newRebateMax: '20000',
      start: '2025-04-01',
      end: '2026-03-31',
    }),
    { effectiveTo: '2026-03-31' },
  ),
  v(
    't.it.2026',
    'income_tax',
    taxValues({
      law: 'it_act_2025',
      year: '2026-27',
      newSlabs: progressive([
        ['400000', '0'],
        ['800000', '10'],
        [null, '25'],
      ]),
      newStd: '70000',
      newRebateLimit: '600000',
      newRebateMax: '30000',
      start: '2026-04-01',
      end: '2027-03-31',
    }),
    { effectiveFrom: '2026-04-01', effectiveTo: '2027-03-31' },
  ),
  v('t.wage_payment:regime', 'wage_payment:regime', { regime: text('new_code') }),
  v('t.wage_payment', 'wage_payment', wagePayment, { regime: 'new_code' }),
];

export function frozenBook(extra: RuleVersion[] = []): RuleBook {
  return RuleBook.create({ packs: STATUTORY_PACKS, versions: [...FROZEN_VERSIONS, ...extra] });
}
