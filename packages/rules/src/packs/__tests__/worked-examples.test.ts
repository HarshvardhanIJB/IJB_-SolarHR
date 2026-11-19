/**
 * WORKED EXAMPLES — CONSISTENCY CHECKS OF THE SEEDED DATA, NOT LEGAL TRUTH.
 * Each case evaluates the seeded formulas for an INVENTED employee and compares with figures
 * worked out by hand from the seeded values. A pass shows the data and formulas agree with each
 * other; it says nothing about whether the seeded values are correct law (they are unverified).
 * All people and salaries are invented.
 */
import { describe, expect, it } from 'vitest';
import { dueDate } from '../../tables';
import { statutoryBook } from '../index';
import { IN, rs, runComponents, runFormula, st } from './helpers';

const book = statutoryBook();
const MH = st('MH');

describe('wages_definition (consistency check)', () => {
  // Invented employee A: low basic, high HRA and conveyance.
  const a = {
    basic: rs(12000),
    da: 0n,
    retaining_allowance: 0n,
    hra: rs(18000),
    conveyance: rs(10000),
    overtime: 0n,
    commission: 0n,
    statutory_bonus: 0n,
    employer_contributions: 0n,
    special_expenses: 0n,
    other_excluded: 0n,
    other_allowances: 0n,
  };
  it('new Code: exclusions above 50% are added back (₹28,000 − ₹20,000 = ₹8,000)', () => {
    const r = runComponents(book, 'wages_definition', 'bases', '2026-01-15', MH, a);
    expect(r).toMatchObject({
      total_remuneration: '₹40,000.00',
      excluded_total: '₹28,000.00',
      add_back: '₹8,000.00',
      code_wages: '₹20,000.00',
      pf_wage: '₹20,000.00',
      esi_wage: '₹20,000.00',
      gratuity_wage: '₹20,000.00',
      basic_da_share: '0.3',
    });
  });
  it('old Acts (before 21 Nov 2025): separate bases from the same inputs', () => {
    const r = runComponents(book, 'wages_definition', 'bases', '2025-10-15', MH, a);
    expect(r).toMatchObject({
      add_back: '₹0.00',
      pf_wage: '₹12,000.00',
      esi_wage: '₹40,000.00',
      esi_coverage_wage: '₹40,000.00',
      bonus_wage: '₹12,000.00',
      gratuity_wage: '₹12,000.00',
    });
  });
  it('new Code: no add-back when exclusions are within 50%; other allowances are wages', () => {
    const b = {
      ...a,
      basic: rs(20000),
      hra: rs(10000),
      conveyance: rs(5000),
      other_allowances: rs(5000),
    };
    const r = runComponents(book, 'wages_definition', 'bases', '2026-01-15', MH, b);
    expect(r).toMatchObject({ add_back: '₹0.00', code_wages: '₹25,000.00', basic_da_share: '0.5' });
  });
});

describe('pf (consistency check)', () => {
  const base = { restrict_to_ceiling: true, eps_member: true, age_years: 30 };
  const run = (date: string, pfWage: number, extra: Record<string, boolean | number> = {}) =>
    runComponents(book, 'pf', 'contribution', date, MH, { ...base, pf_wage: rs(pfWage), ...extra });

  it('below the ₹15,000 ceiling (Aug 2026): ₹12,000', () => {
    expect(run('2026-08-15', 12000)).toMatchObject({
      employee: '₹1,440.00',
      employer_total: '₹1,440.00',
      eps: '₹1,000.00', // 999.60 → nearest rupee
      employer_epf: '₹440.00',
      edli: '₹60.00',
    });
  });
  it('at the ₹15,000 ceiling: EPS 1,249.50 rounds to ₹1,250', () => {
    expect(run('2026-08-15', 15000)).toMatchObject({
      employee: '₹1,800.00',
      eps: '₹1,250.00',
      employer_epf: '₹550.00',
      edli: '₹75.00',
    });
  });
  it('above the ceiling: restricted vs full wage', () => {
    expect(run('2026-08-15', 40000)).toMatchObject({
      contribution_wage: '₹15,000.00',
      employee: '₹1,800.00',
    });
    expect(run('2026-08-15', 40000, { restrict_to_ceiling: false })).toMatchObject({
      employee: '₹4,800.00',
      employer_total: '₹4,800.00',
      eps: '₹1,250.00',
      employer_epf: '₹3,550.00',
      edli: '₹75.00',
    });
  });
  it('after 17 Sep 2026 the ceiling is ₹25,000 (EPS 2,082.50 → ₹2,083, EDLI ₹125)', () => {
    expect(run('2026-10-15', 25000)).toMatchObject({
      employee: '₹3,000.00',
      eps: '₹2,083.00',
      employer_epf: '₹917.00',
      edli: '₹125.00',
    });
    expect(run('2026-10-15', 40000)).toMatchObject({
      contribution_wage: '₹25,000.00',
      employee: '₹3,000.00',
    });
  });
  it('at 58 EPS stops and the whole employer share goes to EPF', () => {
    expect(run('2026-08-15', 15000, { age_years: 58 })).toMatchObject({
      eps: '₹0.00',
      employer_epf: '₹1,800.00',
    });
  });
  it('admin charges: 0.5% of establishment EPF wages, at least ₹500', () => {
    expect(
      runFormula(book, 'pf', 'admin_charges', '2026-08-15', MH, { total_epf_wages: rs(50000) }),
    ).toBe('₹500.00');
    expect(
      runFormula(book, 'pf', 'admin_charges', '2026-08-15', MH, { total_epf_wages: rs(200000) }),
    ).toBe('₹1,000.00');
  });
});

describe('esi (consistency check)', () => {
  const base = {
    covered_earlier_in_period: false,
    is_disabled: false,
    within_disability_waiver: false,
    average_daily_wage: rs(700),
  };
  const run = (date: string, wage: number, extra: Record<string, boolean | bigint> = {}) =>
    runComponents(book, 'esi', 'contribution', date, MH, {
      ...base,
      esi_wage: rs(wage),
      coverage_wage: rs(wage),
      ...extra,
    });

  it('at the ₹21,000 ceiling: covered; each share rounded up (157.50 → ₹158, 682.50 → ₹683)', () => {
    expect(run('2026-07-15', 21000)).toMatchObject({
      covered: 'true',
      employee: '₹158.00',
      employer: '₹683.00',
    });
  });
  it('one rupee above the ceiling and not covered earlier in the period: no contribution', () => {
    expect(run('2026-07-15', 21001)).toMatchObject({
      covered: 'false',
      employee: '₹0.00',
      employer: '₹0.00',
    });
  });
  it('crossing the ceiling mid-period: stays covered to the end of the period', () => {
    expect(run('2026-08-15', 23000, { covered_earlier_in_period: true })).toMatchObject({
      covered: 'true',
      employee: '₹173.00',
      employer: '₹748.00',
    });
  });
  it('low average daily wage: no employee share, employer share still due', () => {
    expect(run('2026-07-15', 4500, { average_daily_wage: rs(150) })).toMatchObject({
      employee: '₹0.00',
      employer: '₹147.00',
    });
  });
  it('disability: employer share waived from 8 May 2026 (SS Rules r.19), not before', () => {
    const d = { is_disabled: true, within_disability_waiver: true };
    expect(run('2026-07-15', 24000, d)).toMatchObject({
      covered: 'true',
      employee: '₹180.00',
      employer: '₹0.00',
    });
    expect(run('2026-04-15', 24000, d)).toMatchObject({ covered: 'true', employer: '₹780.00' });
  });
  it('contribution periods Apr–Sep (1) and Oct–Mar (2)', () => {
    const period = (pay_date: string) =>
      runFormula(book, 'esi', 'contribution_period', pay_date, MH, { pay_date });
    expect([
      period('2026-04-01'),
      period('2026-09-30'),
      period('2026-10-01'),
      period('2027-03-31'),
    ]).toEqual(['1', '1', '2', '2']);
  });
});

describe('professional_tax (consistency check)', () => {
  const pt = (date: string, state: string, basis: number, is_woman = false) =>
    runFormula(book, 'professional_tax', 'amount', date, st(state), {
      basis_amount: rs(basis),
      is_woman,
      exempt: false,
    });

  it('Maharashtra: special February amount; men and women slabs', () => {
    expect(pt('2026-01-15', 'MH', 30000)).toBe('₹200.00');
    expect(pt('2026-02-15', 'MH', 30000)).toBe('₹300.00');
    expect(pt('2026-01-15', 'MH', 9000)).toBe('₹175.00');
    expect(pt('2026-01-15', 'MH', 7500)).toBe('₹0.00');
    expect(pt('2026-01-15', 'MH', 20000, true)).toBe('₹0.00');
    expect(pt('2026-02-15', 'MH', 30000, true)).toBe('₹300.00');
    // Annual total for ₹30,000 a month = 11 × 200 + 300 = ₹2,500 (= annual cap).
  });
  it('Exempt flag gives nil', () => {
    expect(
      runFormula(book, 'professional_tax', 'amount', '2026-02-15', MH, {
        basis_amount: rs(30000),
        is_woman: false,
        exempt: true,
      }),
    ).toBe('₹0.00');
  });
  it('Rajasthan and Delhi: no professional tax', () => {
    expect(pt('2026-02-15', 'RJ', 90000)).toBe('₹0.00');
    expect(pt('2026-02-15', 'DL', 90000)).toBe('₹0.00');
  });
  it('Gujarat: nil up to ₹12,000, ₹200 above, no February change', () => {
    expect(pt('2026-02-15', 'GJ', 12000)).toBe('₹0.00');
    expect(pt('2026-02-15', 'GJ', 12001)).toBe('₹200.00');
  });
  it('Tamil Nadu: half-yearly slab on half-yearly salary, deducted in September and March', () => {
    expect(pt('2026-09-30', 'TN', 240000)).toBe('₹1,250.00');
    expect(pt('2026-09-30', 'TN', 25000)).toBe('₹180.00');
    const due = book
      .resolve('professional_tax', { date: '2026-09-30', scope: st('TN') })
      .calendar('due');
    expect(dueDate(due, 'deduction', '2026-08-15')).toBeNull();
    expect(dueDate(due, 'deduction', '2026-09-15')).toBe('2026-09-30');
    expect(dueDate(due, 'payment', '2027-03-15')).toBe('2027-03-31');
  });
  it('payment due dates per state', () => {
    const due = (state: string) =>
      book.resolve('professional_tax', { date: '2026-01-15', scope: st(state) }).calendar('due');
    expect(dueDate(due('MH'), 'payment', '2026-01-15')).toBe('2026-01-31');
    expect(dueDate(due('KA'), 'payment', '2026-01-15')).toBe('2026-02-20');
    expect(dueDate(due('GJ'), 'payment', '2026-01-15')).toBe('2026-02-15');
  });
});

describe('lwf (consistency check)', () => {
  it('Maharashtra ₹25 / ₹75 in June and December; Rajasthan nothing', () => {
    expect(
      runComponents(book, 'lwf', 'contribution', '2026-06-30', MH, { applicable: true }),
    ).toEqual({ employee: '₹25.00', employer: '₹75.00' });
    expect(
      runComponents(book, 'lwf', 'contribution', '2026-06-30', MH, { applicable: false }),
    ).toEqual({ employee: '₹0.00', employer: '₹0.00' });
    expect(
      runComponents(book, 'lwf', 'contribution', '2026-06-30', st('RJ'), { applicable: true }),
    ).toEqual({ employee: '₹0.00', employer: '₹0.00' });
    const due = book.resolve('lwf', { date: '2026-06-30', scope: MH }).calendar('due');
    expect(dueDate(due, 'deduction', '2026-06-10')).toBe('2026-06-30');
    expect(dueDate(due, 'deduction', '2026-07-10')).toBeNull();
    expect(dueDate(due, 'payment', '2026-12-10')).toBe('2027-01-15');
  });
});

describe('gratuity (consistency check)', () => {
  const g = (
    date: string,
    wage: number,
    years: number,
    months: number,
    fixedTerm = false,
    death = false,
  ) =>
    runComponents(book, 'gratuity', 'amount', date, MH, {
      last_wage: rs(wage),
      completed_years: years,
      extra_months: months,
      is_fixed_term: fixedTerm,
      death_or_disablement: death,
    });

  it('7 years 7 months counts as 8: 30,000 × 15/26 × 8 = 1,38,461.54 → ₹1,38,462', () => {
    expect(g('2026-06-30', 30000, 7, 7)).toMatchObject({
      eligible: 'true',
      countable_years: '8',
      gratuity: '₹1,38,462.00',
    });
  });
  it('4 years 7 months: not eligible (5-year rule)', () => {
    expect(g('2026-06-30', 30000, 4, 7)).toMatchObject({ eligible: 'false', gratuity: '₹0.00' });
  });
  it('fixed-term 1 year 3 months: eligible pro rata under the Code (₹18,750), not under the old Act', () => {
    expect(g('2026-06-30', 26000, 1, 3, true)).toMatchObject({
      eligible: 'true',
      countable_years: '1.25',
      gratuity: '₹18,750.00',
    });
    expect(g('2025-06-30', 26000, 1, 3, true)).toMatchObject({
      eligible: 'false',
      gratuity: '₹0.00',
    });
  });
  it('capped at ₹20 lakh', () => {
    expect(g('2026-06-30', 500000, 30, 0)).toMatchObject({ gratuity: '₹20,00,000.00' });
  });
  it('death: no minimum service (2 years → ₹34,615)', () => {
    expect(g('2026-06-30', 30000, 2, 0, false, true)).toMatchObject({
      eligible: 'true',
      gratuity: '₹34,615.00',
    });
  });
});

describe('bonus (consistency check)', () => {
  const monthly = (wage: number, minWage: number) =>
    runFormula(book, 'bonus', 'monthly_bonus_wage', '2026-03-31', MH, {
      bonus_wage: rs(wage),
      minimum_wage_monthly: rs(minWage),
    });
  const annual = (yearWages: number, declared: string, days: number) =>
    runComponents(book, 'bonus', 'annual_bonus', '2026-03-31', MH, {
      year_bonus_wages: rs(yearWages),
      declared_rate: declared,
      days_worked: days,
    });

  it('monthly bonus wage: capped at max(₹7,000, minimum wage); nil above ₹21,000', () => {
    expect(monthly(18000, 12000)).toBe('₹12,000.00');
    expect(monthly(18000, 5000)).toBe('₹7,000.00');
    expect(monthly(6000, 5000)).toBe('₹6,000.00');
    expect(monthly(21000, 12000)).toBe('₹12,000.00');
    expect(monthly(22000, 12000)).toBe('₹0.00');
  });
  it('annual: 8.33% of ₹1,44,000 = 11,995.20 → ₹11,995; rate clamped to 20%; at least ₹100; 30 days', () => {
    expect(annual(144000, '0.0833', 300)).toMatchObject({ bonus: '₹11,995.00' });
    expect(annual(144000, '0.25', 300)).toMatchObject({ rate_applied: '0.2', bonus: '₹28,800.00' });
    expect(annual(144000, '0.05', 300)).toMatchObject({
      rate_applied: '0.0833',
      bonus: '₹11,995.00',
    });
    expect(annual(1000, '0.0833', 300)).toMatchObject({ bonus: '₹100.00' });
    expect(annual(144000, '0.0833', 20)).toMatchObject({ bonus: '₹0.00' });
  });
});

describe('income_tax (consistency check)', () => {
  const tax = (
    date: string,
    salary: number,
    opts: { regime?: 'new' | 'old'; age?: string; deductions?: number; resident?: boolean } = {},
  ) =>
    runComponents(book, 'income_tax', 'computation', date, MH, {
      salary_income: rs(salary),
      other_income: 0n,
      deductions: rs(opts.deductions ?? 0),
      tax_regime: opts.regime ?? 'new',
      age_band: opts.age ?? 'below_60',
      is_resident: opts.resident ?? true,
    });

  it('1961 Act, tax year 2025-26, new regime: ₹15 lakh salary → ₹97,500', () => {
    // 15,00,000 − 75,000 = 14,25,000; 20,000 + 40,000 + 33,750 = 93,750; cess 3,750.
    expect(tax('2026-01-15', 1500000)).toMatchObject({
      standard_deduction: '₹75,000.00',
      taxable_income: '₹14,25,000.00',
      base_tax: '₹93,750.00',
      rebate: '₹0.00',
      cess: '₹3,750.00',
      total_tax: '₹97,500.00',
    });
  });
  it('1961 Act, tax year 2025-26, old regime: ₹10 lakh salary, ₹1.5 lakh deductions → ₹75,400', () => {
    expect(tax('2026-01-15', 1000000, { regime: 'old', deductions: 150000 })).toMatchObject({
      taxable_income: '₹8,00,000.00',
      base_tax: '₹72,500.00',
      cess: '₹2,900.00',
      total_tax: '₹75,400.00',
    });
  });
  it('1961 Act, old regime: rebate wipes tax at ₹5 lakh', () => {
    expect(tax('2026-01-15', 550000, { regime: 'old' })).toMatchObject({
      base_tax: '₹12,500.00',
      rebate: '₹12,500.00',
      total_tax: '₹0.00',
    });
  });
  it('2025 Act, tax year 2026-27, new regime: full rebate at ₹12 lakh; marginal relief just above', () => {
    expect(tax('2026-07-15', 1275000)).toMatchObject({
      taxable_income: '₹12,00,000.00',
      base_tax: '₹60,000.00',
      rebate: '₹60,000.00',
      total_tax: '₹0.00',
    });
    // 12,10,000: slab tax 61,500 but tax may not exceed the ₹10,000 above the limit.
    expect(tax('2026-07-15', 1285000)).toMatchObject({
      taxable_income: '₹12,10,000.00',
      base_tax: '₹61,500.00',
      rebate: '₹51,500.00',
      tax_after_rebate: '₹10,000.00',
      total_tax: '₹10,400.00',
    });
    expect(tax('2026-07-15', 1285000, { resident: false })).toMatchObject({
      rebate: '₹0.00',
      total_tax: '₹63,960.00',
    });
  });
  it('2025 Act, tax year 2026-27, old regime, age 60–79: ₹9 lakh salary, ₹2 lakh deductions → ₹41,600', () => {
    expect(
      tax('2026-07-15', 900000, { regime: 'old', age: '60_to_79', deductions: 200000 }),
    ).toMatchObject({
      taxable_income: '₹6,50,000.00',
      base_tax: '₹40,000.00',
      rebate: '₹0.00',
      total_tax: '₹41,600.00',
    });
  });
  it('surcharge marginal relief just above ₹50 lakh and ₹1 crore (new regime)', () => {
    expect(tax('2026-07-15', 5085000)).toMatchObject({
      taxable_income: '₹50,10,000.00',
      base_tax: '₹10,83,000.00',
      surcharge: '₹7,000.00',
      cess: '₹43,600.00',
      total_tax: '₹11,33,600.00',
    });
    expect(tax('2026-07-15', 10085000)).toMatchObject({
      taxable_income: '₹1,00,10,000.00',
      base_tax: '₹25,83,000.00',
      surcharge: '₹2,65,000.00',
      total_tax: '₹29,61,920.00',
    });
  });
});

describe('other packs (consistency checks)', () => {
  it('wage_payment: deduction cap 50% (Code); 75% with co-operative under the old Act', () => {
    expect(
      runFormula(book, 'wage_payment', 'max_deductions', '2026-01-15', MH, {
        wages: rs(50000),
        includes_cooperative: true,
      }),
    ).toBe('₹25,000.00');
    expect(
      runFormula(book, 'wage_payment', 'max_deductions', '2025-06-15', MH, {
        wages: rs(50000),
        includes_cooperative: true,
      }),
    ).toBe('₹37,500.00');
  });
  it('working_hours (MH old Act): 26,000 ÷ 26 ÷ 9 × 2 × 10 h = 2,222.22 → ₹2,222', () => {
    expect(
      runFormula(book, 'working_hours', 'overtime_pay', '2026-01-15', MH, {
        ordinary_monthly_wage: rs(26000),
        overtime_hours: 10,
      }),
    ).toBe('₹2,222.00');
  });
  it('leave_statutory: MH 1 per 20 days after 240 days; DL fixed 15 after 12 months', () => {
    const el = (scope: ReturnType<typeof st>, days: number, months: number) =>
      runFormula(book, 'leave_statutory', 'annual_earned_leave', '2026-01-15', scope, {
        days_worked: days,
        months_of_service: months,
      });
    expect(el(MH, 250, 12)).toBe('12');
    expect(el(MH, 200, 12)).toBe('0');
    expect(el(st('DL'), 200, 12)).toBe('15');
    expect(el(st('DL'), 200, 6)).toBe('0');
  });
  it('minimum_wage (Delhi, Apr–Sep 2023 order): floor check', () => {
    const ok = (wage: number, skill: string) =>
      runFormula(book, 'minimum_wage', 'meets_minimum', '2023-06-15', st('DL'), {
        monthly_wage: rs(wage),
        zone: 'all',
        skill,
      });
    expect(ok(17500, 'unskilled')).toBe('true');
    expect(ok(17000, 'unskilled')).toBe('false');
    expect(ok(22744, 'clerical_graduate')).toBe('true');
  });
  it('holiday_work (Karnataka): extra day’s wage per holiday worked unless a substitute holiday is taken', () => {
    const extra = (substitute_taken: boolean) =>
      runFormula(book, 'holiday_work', 'extra_pay', '2026-01-15', st('KA'), {
        daily_wage: rs(1000),
        holidays_worked: 2,
        substitute_taken,
      });
    expect(extra(false)).toBe('₹2,000.00');
    expect(extra(true)).toBe('₹0.00');
  });
  it('tds_calendar and statutory_calendar due dates', () => {
    const tds = (period: string) => book.resolve('tds_calendar', { date: period, scope: IN });
    expect(dueDate(tds('2026-03-15').calendar('due'), 'deposit', '2026-03-15')).toBe('2026-04-30');
    expect(dueDate(tds('2026-04-15').calendar('due'), 'deposit', '2026-04-15')).toBe('2026-05-07');
    expect(dueDate(tds('2026-06-15').calendar('due'), 'quarterly_statement', '2026-06-15')).toBe(
      '2026-07-31',
    );
    expect(dueDate(tds('2027-03-15').calendar('due'), 'quarterly_statement', '2027-03-15')).toBe(
      '2027-05-31',
    );
    expect(dueDate(tds('2026-03-15').calendar('due'), 'annual_certificate', '2026-03-15')).toBe(
      '2026-06-15',
    );
    const cal = book
      .resolve('statutory_calendar', { date: '2026-09-15', scope: MH })
      .calendar('due');
    expect(dueDate(cal, 'pf_payment', '2026-09-15')).toBe('2026-10-15');
    expect(dueDate(cal, 'esi_payment', '2026-09-15')).toBe('2026-10-15');
    expect(dueDate(cal, 'bonus_payment', '2026-03-31')).toBe('2026-11-30');
  });
});
