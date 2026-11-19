/**
 * GOLDEN CASES for the salary tax calculator (`salary-tax/1`) on the frozen, INVENTED rule book
 * (fixtures/frozen-book.ts + fixtures/frozen-tax.ts). Every figure is worked by hand below from
 * these invented values — none is statutory:
 *   2025-26 (it_act_1961): new slabs nil to ₹3 L, 10 % to ₹7 L, 20 % above; standard deduction
 *     ₹60,000; rebate to ₹5 L taxable, max ₹20,000.
 *   2026-27 (it_act_2025): new slabs nil to ₹4 L, 10 % to ₹8 L, 25 % above; standard deduction
 *     ₹70,000; rebate to ₹6 L, max ₹30,000; new-regime marginal relief on the rebate.
 *   Old regime (both years): nil to ₹2.5 L, 5 % to ₹5 L, 20 % to ₹10 L, 30 % above; standard
 *     deduction ₹40,000; rebate to ₹4 L, max ₹7,500, no marginal relief.
 *   Surcharge 8 % above ₹30 L, 12 % above ₹60 L (old: 20 % above ₹1.2 crore), marginal relief at
 *   each threshold; cess 5 %; income and tax rounded to the nearest ₹10 (halves away from zero).
 *   HRA: least of HRA, rent − 8 % of basic, 45 % (xcity; ycity too from 2026-27) / 35 % of basic.
 *   Combined investments limit ₹1,20,000; own NPS extra ₹40,000; employer NPS 9 % (old) / 12 %
 *   (new) of basic; health ₹20,000 (₹40,000 senior); deposit interest ₹8,000; self-occupied
 *   interest ₹1,50,000; house-property loss set-off ₹1,00,000; children education ₹200 and hostel
 *   ₹500 per child a month (two children); car ₹2,000 (employer, small) + driver ₹1,000 a month.
 *   Regime change accepted up to month 9 of the year (December). TDS per period rounded to ₹1.
 * Policy: instalment = round_rupee(remaining_tax / remaining_periods). State XB: no PT or LWF.
 * People and salaries are invented.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type TaxDetails,
  type TaxPolicy,
  type TaxSheet,
} from '../index';
import { POLICY, employee, fixedSalary, month, rs, show } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';

const book = frozenBook();
const XB = { country: 'IN', state: 'XB', entity: 'INVCO' };

interface Case {
  ym: string;
  regime?: 'new' | 'old';
  basic: number;
  hra?: number;
  special?: number;
  ytd?: number;
  ytdTds?: number;
  details?: TaxDetails;
  tax?: TaxPolicy;
  oneOff?: number;
  employment?: EmployeeInput['employment'];
  ageBand?: EmployeeInput['tax']['ageBand'];
  period?: EmployeeInput['period'];
}

function input(c: Case): EmployeeInput {
  const base = employee(c.ym, {
    scope: XB,
    salary: [
      fixedSalary({
        basic: c.basic,
        ...(c.hra !== undefined ? { hra: c.hra } : {}),
        ...(c.special !== undefined ? { special: c.special } : {}),
      }),
    ],
    ...(c.employment ? { employment: c.employment } : {}),
    ...(c.period ? { period: c.period } : {}),
  });
  const tax: EmployeeInput['tax'] = {
    regime: c.regime ?? 'new',
    ageBand: c.ageBand ?? 'below_60',
    resident: true,
    ytdTaxableSalary: rs(c.ytd ?? 0),
    ytdTds: rs(c.ytdTds ?? 0),
    ...(c.details ? { details: c.details } : {}),
  };
  return {
    ...base,
    statutory: { ...base.statutory, minimumWage: null },
    tax,
    oneOffEarnings: c.oneOff
      ? [{ code: 'bonus', amount: rs(c.oneOff), category: 'statutory_bonus', taxable: true }]
      : [],
    policy: { ...POLICY, ...(c.tax ? { tax: c.tax } : {}) },
  };
}

const run = (c: Case) => computeEmployee(book, input(c), { taxCalculator: salaryTaxCalculator });
const tds = (r: EmployeeResult) => show(r.lines.find((l) => l.code === 'tds')?.amount ?? 0n);
const sheet = (r: EmployeeResult) => r.taxSheet as TaxSheet;
const annual = (r: EmployeeResult, regime: 'new' | 'old') =>
  show(sheet(r).regimes.find((x) => x.regime === regime)?.annualTax ?? -1n);
const line = (r: EmployeeResult, regime: 'new' | 'old', key: string) =>
  show(
    sheet(r)
      .regimes.find((x) => x.regime === regime)
      ?.lines.find((l) => l.key === key)?.amount ?? -1n,
  );
const codes = (r: EmployeeResult) => r.issues.map((i) => i.code);
/** TDS computed for the period (the payslip line may be limited by net pay). */
const due = (r: EmployeeResult) => show(sheet(r).tds.amount);
/** Stored records of earlier months (what the payroll-run service passes back). */
const history = (from: string, n: number, basic: number, tdsEach: number): TaxDetails['months'] =>
  Array.from({ length: n }, (_, i) => ({
    periodFrom: `${addMonthsYm(from, i)}-01`,
    taxableSalary: rs(basic),
    hraReceived: 0n,
    basicSalary: rs(basic),
    professionalTax: 0n,
    tds: rs(tdsEach),
    regime: 'old' as const,
  }));
function addMonthsYm(ym: string, k: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + m - 1 + k;
  return `${(t - (t % 12)) / 12}-${String((t % 12) + 1).padStart(2, '0')}`;
}
const blocking = (r: EmployeeResult) => r.issues.filter((i) => i.severity === 'blocking');

/** Last period of 2026-27 (March 2027): the year's tax is fully due now. */
const yearEnd = (annualSalary: number, regime: 'new' | 'old') =>
  run({ ym: '2027-03', regime, basic: 100000, ytd: annualSalary - 100000 });

describe('both regimes × both tax laws (April, full year projected, basic only)', () => {
  it('low income ₹30,000 a month: nil in every regime and year', () => {
    // 2025-26: 3,60,000 − 60,000 = 3,00,000 → nil (new); old 3,20,000 → 3,500, rebate 3,500 → nil.
    // 2026-27: 3,60,000 − 70,000 = 2,90,000 → nil; old as before.
    for (const ym of ['2025-04', '2026-04']) {
      const r = run({ ym, basic: 30000 });
      expect(blocking(r)).toEqual([]);
      expect(annual(r, 'new')).toBe('0.00');
      expect(annual(r, 'old')).toBe('0.00');
      expect(sheet(r).comparison.lower).toBe('equal');
      expect(r.lines.find((l) => l.code === 'tds')).toBeUndefined();
    }
  });

  it('middle income ₹1,00,000 a month, 2025-26 (Income-tax Act 1961 version)', () => {
    // New: 12,00,000 − 60,000 = 11,40,000 → 10 % × 4,00,000 + 20 % × 4,40,000 = 1,28,000;
    //   cess 6,400 → 1,34,400; April TDS 1,34,400 / 12 = 11,200.
    // Old: 11,60,000 → 12,500 + 1,00,000 + 30 % × 1,60,000 = 1,60,500; cess 8,025 → 1,68,525 →
    //   1,68,530; TDS 1,68,530 / 12 = 14,044.17 → 14,044.
    const n = run({ ym: '2025-04', basic: 100000 });
    expect(tds(n)).toBe('11200.00');
    expect(annual(n, 'new')).toBe('134400.00');
    expect(annual(n, 'old')).toBe('168530.00');
    expect(sheet(n).comparison).toEqual({
      new: rs(134400),
      old: rs(168530),
      lower: 'new',
      difference: rs(34130),
    });
    expect(n.facts.tax).toMatchObject({ law: 'it_act_1961', taxYear: '2025-26', regime: 'new' });
    const o = run({ ym: '2025-04', regime: 'old', basic: 100000 });
    expect(tds(o)).toBe('14044.00');
    expect(sheet(o).regime.applied).toBe('old');
  });

  it('middle income ₹1,00,000 a month, 2026-27 (Income-tax Act 2025 version)', () => {
    // New: 12,00,000 − 70,000 = 11,30,000 → 40,000 + 25 % × 3,30,000 = 1,22,500; cess 6,125 →
    //   1,28,625 → 1,28,630; TDS 10,719.17 → 10,719. Old unchanged: 1,68,530 → 14,044.
    const n = run({ ym: '2026-04', basic: 100000 });
    expect(tds(n)).toBe('10719.00');
    expect(annual(n, 'new')).toBe('128630.00');
    expect(sheet(n).comparison).toMatchObject({ lower: 'new', difference: rs(39900) });
    expect(n.facts.tax).toMatchObject({ law: 'it_act_2025', taxYear: '2026-27' });
    expect(tds(run({ ym: '2026-04', regime: 'old', basic: 100000 }))).toBe('14044.00');
  });

  it('high income ₹4,00,000 a month (8 % surcharge band), both years', () => {
    // 2026-27 new: 48,00,000 − 70,000 = 47,30,000 → 40,000 + 25 % × 39,30,000 = 10,22,500.
    //   Surcharge 8 % = 81,800; relief cap: tax at ₹30 L 5,90,000 + 17,30,000 − 10,22,500 =
    //   12,97,500 (not binding). Cess 5 % × 11,04,300 = 55,215 → 11,59,515 → 11,59,520.
    //   TDS 96,626.67 → 96,627.
    // Old (both years): 47,60,000 → 1,12,500 + 30 % × 37,60,000 = 12,40,500; surcharge 99,240;
    //   cess 66,987 → 14,06,727 → 14,06,730; TDS 1,17,227.50 → 1,17,228.
    // 2025-26 new: 47,40,000 → 40,000 + 20 % × 40,40,000 = 8,48,000; surcharge 67,840; cess
    //   45,792 → 9,61,632 → 9,61,630; TDS 80,135.83 → 80,136.
    const n26 = run({ ym: '2026-04', basic: 400000 });
    expect(tds(n26)).toBe('96627.00');
    expect(annual(n26, 'new')).toBe('1159520.00');
    expect(line(n26, 'new', 'tax.surcharge')).toBe('81800.00');
    expect(annual(n26, 'old')).toBe('1406730.00');
    expect(tds(run({ ym: '2026-04', regime: 'old', basic: 400000 }))).toBe('117228.00');
    const n25 = run({ ym: '2025-04', basic: 400000 });
    expect(tds(n25)).toBe('80136.00');
    expect(annual(n25, 'old')).toBe('1406730.00');
    expect(tds(run({ ym: '2025-04', regime: 'old', basic: 400000 }))).toBe('117228.00');
  });
});

describe('rebate boundary and marginal relief (2026-27, March: whole year due)', () => {
  it('new regime: rebate in full at the limit, marginal relief just above, none further up', () => {
    // 6,70,000 − 70,000 = 6,00,000 ≤ limit: tax 10 % × 2,00,000 = 20,000, rebate 20,000 → nil.
    expect(annual(yearEnd(670000, 'new'), 'new')).toBe('0.00');
    // 6,00,100: tax 20,010 > excess 100 → rebate 19,910, tax 100; cess 5 → 105 → ₹10: 110.
    const just = yearEnd(670100, 'new');
    expect(line(just, 'new', 'tax.rebate')).toBe('19910.00');
    expect(tds(just)).toBe('110.00');
    // 6,15,000: tax 21,500, excess 15,000 → rebate 6,500, tax 15,000; cess 750 → 15,750.
    expect(tds(yearEnd(685000, 'new'))).toBe('15750.00');
    // 6,30,000: tax 23,000 < excess 30,000 → no relief; cess 1,150 → 24,150.
    expect(line(yearEnd(700000, 'new'), 'new', 'tax.rebate')).toBe('0.00');
    expect(tds(yearEnd(700000, 'new'))).toBe('24150.00');
  });

  it('old regime: full rebate at the limit, a cliff just above (no marginal relief in the frozen rule)', () => {
    // 4,40,000 − 40,000 = 4,00,000: 5 % × 1,50,000 = 7,500, rebate 7,500 → nil.
    expect(tds(yearEnd(440000, 'old'))).toBe('0.00');
    // 4,00,010: 7,500.50, no rebate; cess 375.03 → 7,875.53 → 7,880.
    expect(tds(yearEnd(440010, 'old'))).toBe('7880.00');
  });
});

describe('surcharge boundaries and marginal relief (2026-27, March)', () => {
  it('new regime at ₹30 lakh and ₹60 lakh', () => {
    // 30,70,000 − 70,000 = 30,00,000: no surcharge; 5,90,000 + cess 29,500 = 6,19,500.
    expect(due(yearEnd(3070000, 'new'))).toBe('619500.00');
    // 30,10,000: tax 5,92,500; 8 % = 47,400 but relief caps at 5,90,000 + 10,000 − 5,92,500 =
    //   7,500; cess 5 % × 6,00,000 = 30,000 → 6,30,000.
    const r30 = yearEnd(3080000, 'new');
    expect(line(r30, 'new', 'tax.surcharge')).toBe('7500.00');
    expect(due(r30)).toBe('630000.00');
    // 60,00,000: tax 13,40,000, 8 % = 1,07,200 (cap 22,50,000); cess 72,360 → 15,19,560.
    expect(due(yearEnd(6070000, 'new'))).toBe('1519560.00');
    // 60,10,000: tax 13,42,500; 12 % = 1,61,100; cap 13,40,000 + 1,07,200 + 10,000 − 13,42,500 =
    //   1,14,700; cess 5 % × 14,57,200 = 72,860 → 15,30,060.
    const r60 = yearEnd(6080000, 'new');
    expect(line(r60, 'new', 'tax.surcharge')).toBe('114700.00');
    expect(due(r60)).toBe('1530060.00');
  });

  it('old regime at ₹30 lakh, ₹60 lakh and ₹1.2 crore', () => {
    // 30,10,000: tax 7,15,500; 8 % = 57,240; cap 7,12,500 + 10,000 − 7,15,500 = 7,000; cess 36,125
    //   → 7,58,625 → 7,58,630.
    const a = yearEnd(3050000, 'old');
    expect(line(a, 'old', 'tax.surcharge')).toBe('7000.00');
    expect(due(a)).toBe('758630.00');
    // 60,10,000: tax 16,15,500; 12 % = 1,93,860; cap 16,12,500 × 1.08 + 10,000 − 16,15,500 =
    //   1,36,000; cess 87,575 → 18,39,075 → 18,39,080.
    const b = yearEnd(6050000, 'old');
    expect(line(b, 'old', 'tax.surcharge')).toBe('136000.00');
    expect(due(b)).toBe('1839080.00');
    // 1,20,00,000: tax 34,12,500; 12 % = 4,09,500 (cap 43,29,000); cess 1,91,100 → 40,13,100.
    expect(due(yearEnd(12040000, 'old'))).toBe('4013100.00');
    // 1,20,10,000: tax 34,15,500; 20 % = 6,83,100; cap 34,12,500 × 1.12 + 10,000 − 34,15,500 =
    //   4,16,500; cess 5 % × 38,32,000 = 1,91,600 → 40,23,600.
    const c = yearEnd(12050000, 'old');
    expect(line(c, 'old', 'tax.surcharge')).toBe('416500.00');
    expect(due(c)).toBe('4023600.00');
  });
});

describe('HRA exemption (old regime, 2026-27, April, rent all year): each limb binding', () => {
  const rent = (monthly: number, city: string): TaxDetails => ({
    rent: [{ from: '2026-04-01', to: '2027-03-31', monthlyRent: rs(monthly), city }],
  });
  const hra = (r: EmployeeResult) => line(r, 'old', 'exempt.hra.1');
  // Basic 50,000 a month → 6,00,000 a year; 8 % = 48,000; 45 % = 2,70,000; 35 % = 2,10,000.

  it('HRA received binds (₹10,000 a month)', () => {
    // min(1,20,000; 3,60,000 − 48,000 = 3,12,000; 2,70,000) = 1,20,000. Gross 7,20,000 −
    // 1,20,000 − 40,000 = 5,60,000 → 12,500 + 20 % × 60,000 = 24,500; cess 1,225 → 25,725 →
    // 25,730; TDS 2,144.17 → 2,144.
    const r = run({
      ym: '2026-04',
      regime: 'old',
      basic: 50000,
      hra: 10000,
      details: rent(30000, 'xcity'),
    });
    expect(hra(r)).toBe('120000.00');
    expect(tds(r)).toBe('2144.00');
    const l = sheet(r).regimes[1]?.lines.find((x) => x.key === 'exempt.hra.1');
    expect(l?.labelParams).toEqual({
      city: 'xcity',
      from: '2026-04',
      months: '12',
      rent: String(rs(360000)),
      to: '2027-03',
    });
    expect(l?.reference).toEqual({ law: 'it_act_2025', section: 'INV-HRA-25' });
    expect(l?.explain.map((e) => e.title)).toContain('component:limb_rent_excess');
    // The new regime gives no HRA exemption.
    expect(line(r, 'new', 'exempt.hra.1')).toBe('0.00');
  });

  it('rent less 8 % of salary binds', () => {
    // min(3,00,000; 1,80,000 − 48,000 = 1,32,000; 2,70,000) = 1,32,000.
    const r = run({
      ym: '2026-04',
      regime: 'old',
      basic: 50000,
      hra: 25000,
      details: rent(15000, 'xcity'),
    });
    expect(hra(r)).toBe('132000.00');
  });

  it('share of salary binds: 35 % outside the listed cities, 45 % in xcity', () => {
    // min(3,00,000; 3,12,000; 2,10,000) = 2,10,000; in xcity 2,70,000.
    const base = { ym: '2026-04', regime: 'old' as const, basic: 50000, hra: 25000 };
    expect(hra(run({ ...base, details: rent(30000, 'zcity') }))).toBe('210000.00');
    expect(hra(run({ ...base, details: rent(30000, 'xcity') }))).toBe('270000.00');
  });

  it('ycity counts as a listed city only under the 2026-27 version', () => {
    const base = { regime: 'old' as const, basic: 50000, hra: 25000 };
    const d = (from: string, to: string): TaxDetails => ({
      rent: [{ from, to, monthlyRent: rs(30000), city: 'ycity' }],
    });
    expect(hra(run({ ...base, ym: '2026-04', details: d('2026-04-01', '2027-03-31') }))).toBe(
      '270000.00',
    );
    expect(hra(run({ ...base, ym: '2025-04', details: d('2025-04-01', '2026-03-31') }))).toBe(
      '210000.00',
    );
  });

  it('a move mid-year gives one HRA test per stretch of months', () => {
    // Apr–Sep xcity, Oct–Mar zcity, ₹20,000 rent: per 6 months HRA 1,50,000, basic 3,00,000;
    // rent 1,20,000 − 24,000 = 96,000; share 1,35,000 / 1,05,000 → 96,000 each.
    const r = run({
      ym: '2026-04',
      regime: 'old',
      basic: 50000,
      hra: 25000,
      details: {
        rent: [
          { from: '2026-04-01', to: '2026-09-30', monthlyRent: rs(20000), city: 'xcity' },
          { from: '2026-10-01', to: '2027-03-31', monthlyRent: rs(20000), city: 'zcity' },
        ],
      },
    });
    expect(line(r, 'old', 'exempt.hra.1')).toBe('96000.00');
    expect(line(r, 'old', 'exempt.hra.2')).toBe('96000.00');
  });
});

describe('deduction heads: per-head limits and the combined limit (2026-27, April, ₹1 L a month)', () => {
  const details: TaxDetails = {
    parentsSenior: true,
    claims: {
      investments: { declared: rs(100000) },
      pension_fund: { declared: rs(30000) },
      nps_employee: { declared: rs(20000) },
      nps_additional: { declared: rs(50000) },
      nps_employer: { declared: rs(120000) },
      health_self: { declared: rs(30000) },
      health_parents: { declared: rs(45000) },
      education_loan_interest: { declared: rs(15000) },
      deposit_interest: { declared: rs(12000) },
    },
  };

  it('old regime', () => {
    // Combined 1,50,000 → 1,20,000 (investments 1,00,000, pension 20,000, own NPS 0); extra NPS
    // 40,000; employer NPS min(1,20,000, 9 % × 12,00,000 = 1,08,000); health 20,000; parents
    // (senior) 40,000; education loan 15,000; deposits 8,000 → total 3,51,000.
    // 12,00,000 − 40,000 − 3,51,000 = 8,09,000 → 12,500 + 20 % × 3,09,000 = 74,300; cess 3,715 →
    // 78,015 → 78,020; TDS 6,501.67 → 6,502.
    const r = run({ ym: '2026-04', regime: 'old', basic: 100000, details });
    expect(line(r, 'old', 'deduction.investments')).toBe('100000.00');
    expect(line(r, 'old', 'deduction.pension_fund')).toBe('20000.00');
    expect(line(r, 'old', 'deduction.nps_employee')).toBe('0.00');
    expect(line(r, 'old', 'deduction.nps_additional')).toBe('40000.00');
    expect(line(r, 'old', 'deduction.nps_employer')).toBe('108000.00');
    expect(line(r, 'old', 'deduction.health_self')).toBe('20000.00');
    expect(line(r, 'old', 'deduction.health_parents')).toBe('40000.00');
    expect(line(r, 'old', 'deduction.education_loan_interest')).toBe('15000.00');
    expect(line(r, 'old', 'deduction.deposit_interest')).toBe('8000.00');
    expect(line(r, 'old', 'deduction.total')).toBe('351000.00');
    expect(tds(r)).toBe('6502.00');
    const inv = sheet(r).regimes[1]?.lines.find((l) => l.key === 'deduction.investments');
    expect(inv?.reference).toEqual({ law: 'it_act_2025', section: 'INV-investments-25' });
    expect(inv?.labelParams).toEqual({ counted: String(rs(100000)), declared: String(rs(100000)) });
  });

  it('new regime allows only the employer NPS head; the comparison reports the lower regime', () => {
    // Employer NPS min(1,20,000, 12 % × 12,00,000 = 1,44,000) = 1,20,000. 12,00,000 − 70,000 −
    // 1,20,000 = 10,10,000 → 40,000 + 25 % × 2,10,000 = 92,500; cess 4,625 → 97,125 → 97,130.
    const r = run({ ym: '2026-04', regime: 'new', basic: 100000, details });
    expect(line(r, 'new', 'deduction.total')).toBe('120000.00');
    expect(line(r, 'new', 'deduction.investments')).toBe('0.00');
    expect(annual(r, 'new')).toBe('97130.00');
    expect(sheet(r).comparison).toEqual({
      new: rs(97130),
      old: rs(78020),
      lower: 'old',
      difference: rs(19110),
    });
    // The employee stays in the regime they asked for.
    expect(sheet(r).regime.applied).toBe('new');
  });
});

describe('perquisites, children allowances, other income, house property and relief', () => {
  it('old and new regime, April 2026', () => {
    // Salary 50,000 + special 1,750 = 6,21,000 a year; car 12 × (2,000 + 1,000) = 36,000; club
    // 10,000 → gross 6,67,000. Old: allowances exempt 200 × 2 × 12 = 4,800 + 500 × 2 × 12 =
    // 12,000 = 16,800; 6,67,000 − 16,800 − 40,000 = 6,10,200; other 20,000 + let-out 30,000 →
    // 6,60,200 → 12,500 + 20 % × 1,60,200 = 44,540; cess 2,227 → 46,767 → 46,770; relief 2,000 →
    // 44,770; TDS 3,730.83 → 3,731.
    // New: 6,67,000 − 70,000 + 50,000 = 6,47,000 → 24,700 (above ₹6 L, relief not binding);
    // cess 1,235 → 25,935 → 25,940; relief → 23,940.
    const details: TaxDetails = {
      motorCar: {
        costBearer: 'employer',
        engineBand: 'small',
        withDriver: true,
        from: '2026-04-01',
      },
      perquisites: [{ code: 'club', amount: rs(10000) }],
      allowances: { children: 3, educationAllowance: rs(6000), hostelAllowance: rs(15000) },
      otherIncome: rs(20000),
      houseProperty: { selfOccupiedInterest: { declared: 0n }, letOutIncome: rs(30000) },
      arrearsRelief: rs(2000),
    };
    const r = run({ ym: '2026-04', regime: 'old', basic: 50000, special: 1750, details });
    expect(line(r, 'old', 'perquisite.motor_car')).toBe('36000.00');
    expect(line(r, 'old', 'perquisite.club')).toBe('10000.00');
    expect(line(r, 'old', 'salary.gross')).toBe('667000.00');
    expect(line(r, 'old', 'exempt.allowances')).toBe('16800.00');
    expect(line(r, 'old', 'income.house_property')).toBe('30000.00');
    expect(line(r, 'old', 'tax.relief')).toBe('2000.00');
    expect(annual(r, 'old')).toBe('44770.00');
    expect(tds(r)).toBe('3731.00');
    expect(annual(r, 'new')).toBe('23940.00');
    expect(sheet(r).comparison).toMatchObject({ lower: 'new', difference: rs(20830) });
  });
});

describe('previous employer and a joiner in January', () => {
  it('joins 11 Jan 2027 with Form-16-style figures from the previous employer', () => {
    // January: 80,000 × 21/31 = 54,193.55 → 54,194; Feb–Mar projected 1,60,000 → 2,14,194.
    // Previous: gross 7,00,000 − exemptions 50,000 = 6,50,000; TDS 40,000.
    // New: 8,64,194 − 70,000 = 7,94,194 → 7,94,190 → 10 % × 3,94,190 = 39,419; cess 1,970.95 →
    // 41,389.95 → 41,390. Still due 41,390 − 40,000 = 1,390 over 3 periods = 463.33 → 463.
    const r = run({
      ym: '2027-01',
      basic: 80000,
      employment: { joiningDate: '2027-01-11' },
      details: {
        previousEmployers: [
          {
            grossSalary: rs(700000),
            exemptions: rs(50000),
            professionalTax: rs(2000),
            tds: rs(40000),
          },
        ],
      },
    });
    expect(blocking(r)).toEqual([]);
    expect(line(r, 'new', 'salary.current.this_period')).toBe('54194.00');
    expect(line(r, 'new', 'salary.previous_employer')).toBe('650000.00');
    expect(annual(r, 'new')).toBe('41390.00');
    expect(sheet(r).tds.lines.find((l) => l.key === 'tds.deducted_previous')?.amount).toBe(
      rs(40000),
    );
    expect(tds(r)).toBe('463.00');
    expect(r.facts.tax?.periodsRemainingAfterThis).toBe('2');
  });
});

describe('a leaver in June', () => {
  it('leaves 15 Jun 2026 with a ₹5 lakh final settlement: the whole balance is due now', () => {
    // June 1,00,000 × 15/30 = 50,000; year = 2,00,000 + 50,000 + 5,00,000 = 7,50,000 → 6,80,000
    // → 10 % × 2,80,000 = 28,000 (above ₹6 L; relief not binding); cess 1,400 → 29,400.
    // Deducted so far 21,438 → 7,962 now under either one-off method.
    for (const oneOffMethod of ['tax_in_month', 'spread'] as const) {
      const r = run({
        ym: '2026-06',
        basic: 100000,
        ytd: 200000,
        ytdTds: 21438,
        oneOff: 500000,
        employment: { joiningDate: '2024-01-01', exitDate: '2026-06-15' },
        tax: { oneOffMethod },
      });
      expect(r.facts.tax?.periodsRemainingAfterThis).toBe('0');
      expect(annual(r, 'new')).toBe('29400.00');
      expect(tds(r)).toBe('7962.00');
    }
  });
});

describe('one-off bonus under both policy methods (Oct 2026, new regime)', () => {
  // Regular year 1,28,630; with a ₹50,000 bonus 11,80,000 → 1,35,000 + 6,750 = 1,41,750.
  // Deducted Apr–Sep 6 × 10,719 = 64,314.
  const c = {
    ym: '2026-10',
    basic: 100000,
    ytd: 600000,
    ytdTds: 64314,
    oneOff: 50000,
  };
  it('tax_in_month: regular instalment plus the whole extra tax now', () => {
    // (1,28,630 − 64,314) / 6 = 10,719.33 → 10,719; + 13,120 = 23,839.
    const r = run({ ...c, tax: { oneOffMethod: 'tax_in_month' } });
    expect(tds(r)).toBe('23839.00');
    expect(sheet(r).tds.lines.find((l) => l.key === 'tds.one_off')?.amount).toBe(rs(13120));
  });
  it('spread: the extra tax is spread over this and the remaining five periods', () => {
    // (1,41,750 − 64,314) / 6 = 12,906.
    const r = run({ ...c, tax: { oneOffMethod: 'spread' } });
    expect(tds(r)).toBe('12906.00');
    expect(sheet(r).tds.method).toBe('spread');
  });
});

describe('mid-year regime change (accepted up to month 9 = December)', () => {
  it('October: change from new to old accepted; TDS catches up to the old-regime tax', () => {
    // Old year 1,68,530; deducted 64,314 under new; (1,68,530 − 64,314) / 6 = 17,369.33 → 17,369.
    const r = run({
      ym: '2026-10',
      regime: 'old',
      basic: 100000,
      ytd: 600000,
      ytdTds: 64314,
      details: { regimeSoFar: 'new' },
    });
    expect(sheet(r).regime).toEqual({
      requested: 'old',
      applied: 'old',
      default: 'new',
      change: 'changed',
    });
    expect(codes(r)).toContain('TAX_REGIME_CHANGED');
    expect(tds(r)).toBe('17369.00');
  });
  it('January: change refused, TDS stays in the regime applied so far', () => {
    // New year 1,28,630; deducted 9 × 10,719 = 96,471; 32,159 / 3 = 10,719.67 → 10,720.
    const r = run({
      ym: '2027-01',
      regime: 'old',
      basic: 100000,
      ytd: 900000,
      ytdTds: 96471,
      details: { regimeSoFar: 'new' },
    });
    expect(sheet(r).regime.change).toBe('refused');
    expect(sheet(r).regime.applied).toBe('new');
    expect(codes(r)).toContain('TAX_REGIME_CHANGE_NOT_ALLOWED');
    expect(tds(r)).toBe('10720.00');
  });
});

describe('mid-year declaration change (old regime, ₹1 L a month)', () => {
  const inv = (declared: number, verified?: number): TaxDetails => ({
    claims: {
      investments: {
        declared: rs(declared),
        ...(verified !== undefined ? { verified: rs(verified) } : {}),
      },
    },
  });
  it('investments declared in November: TDS eases off', () => {
    // With 1,20,000: 10,40,000 → 1,12,500 + 12,000 = 1,24,500; cess 6,225 → 1,30,725 → 1,30,730.
    // Deducted Apr–Oct 7 × 14,044 = 98,308; 32,422 / 5 = 6,484.40 → 6,484.
    const r = run({
      ym: '2026-11',
      regime: 'old',
      basic: 100000,
      ytd: 700000,
      ytdTds: 98308,
      details: inv(120000),
    });
    expect(tds(r)).toBe('6484.00');
  });
  it('declaration withdrawn in November: TDS catches up', () => {
    // Deducted 7 × 10,894 (1,30,730 / 12 = 10,894.17) = 76,258; (1,68,530 − 76,258) / 5 =
    // 18,454.40 → 18,454.
    const r = run({
      ym: '2026-11',
      regime: 'old',
      basic: 100000,
      ytd: 700000,
      ytdTds: 76258,
      details: inv(0),
    });
    expect(tds(r)).toBe('18454.00');
  });
  it('proofs not verified by the January cut-off: only the verified part counts', () => {
    const policy: TaxPolicy = { oneOffMethod: 'tax_in_month', proofsRequiredFromMonth: 1 };
    // December (before the cut-off): declared 1,20,000 counts → 1,30,730; deducted 8 × 10,894 =
    // 87,152; 43,578 / 4 = 10,894.50 → 10,895.
    const dec = run({
      ym: '2026-12',
      regime: 'old',
      basic: 100000,
      ytd: 800000,
      ytdTds: 87152,
      details: inv(120000, 50000),
      tax: policy,
    });
    expect(sheet(dec).proofsOnly).toBe(false);
    expect(tds(dec)).toBe('10895.00');
    // January: verified 50,000 only → 11,10,000 → 1,12,500 + 33,000 = 1,45,500; cess 7,275 →
    // 1,52,775 → 1,52,780; deducted 9 × 10,894 = 98,046; 54,734 / 3 = 18,244.67 → 18,245.
    const jan = run({
      ym: '2027-01',
      regime: 'old',
      basic: 100000,
      ytd: 900000,
      ytdTds: 98046,
      details: inv(120000, 50000),
      tax: policy,
    });
    expect(sheet(jan).proofsOnly).toBe(true);
    expect(codes(jan)).toContain('TAX_PROOFS_PENDING');
    expect(tds(jan)).toBe('18245.00');
  });
});

describe('tax falls to zero mid-year', () => {
  it('declarations in October exceed what is still due: no TDS, no refund through payroll', () => {
    // Old: 12,00,000 − 40,000 − house property loss 1,50,000 limited to 1,00,000 − investments
    // 1,20,000 − extra NPS 40,000 − health 20,000 − employer NPS 1,08,000 = 7,72,000 → 12,500 +
    // 54,400 = 66,900; cess 3,345 → 70,245 → 70,250. Deducted 6 × 14,044 = 84,264 > 70,250.
    const r = run({
      ym: '2026-10',
      regime: 'old',
      basic: 100000,
      ytd: 600000,
      ytdTds: 84264,
      details: {
        months: history('2026-04', 6, 100000, 14044),
        houseProperty: { selfOccupiedInterest: { declared: rs(150000) }, letOutIncome: 0n },
        claims: {
          investments: { declared: rs(120000) },
          nps_additional: { declared: rs(40000) },
          health_self: { declared: rs(20000) },
          nps_employer: { declared: rs(108000) },
        },
      },
    });
    expect(line(r, 'old', 'income.house_property')).toBe('-100000.00');
    expect(annual(r, 'old')).toBe('70250.00');
    expect(r.lines.find((l) => l.code === 'tds')).toBeUndefined();
    expect(sheet(r).tds.amount).toBe(0n);
    expect(codes(r)).not.toContain('TAX_HISTORY_INCOMPLETE');
    expect(r.issues).toContainEqual({
      code: 'TAX_EXCESS_DEDUCTED',
      severity: 'warning',
      params: { excess: String(rs(14014)) },
    });
    expect(r.totals.net >= 0n).toBe(true);
  });
});

describe('payments either side of 1 April 2026', () => {
  it('March 2026 pay: 1961 Act version, tax year 2025-26; April 2026 pay: 2025 Act, 2026-27', () => {
    // March: year 1,34,400, deducted 11 × 11,200 → 11,200 now.
    const mar = run({
      ym: '2026-03',
      basic: 100000,
      ytd: 1100000,
      ytdTds: 123200,
      details: { taxYear: '2025-26' },
    });
    expect(tds(mar)).toBe('11200.00');
    expect(sheet(mar)).toMatchObject({
      law: 'it_act_1961',
      taxYear: '2025-26',
      taxYearStart: '2025-04-01',
      taxYearEnd: '2026-03-31',
    });
    expect(mar.lines.find((l) => l.code === 'tds')?.labelParams).toEqual({ section: 'S-INV-61' });
    // April: a new tax year from nil: 10,719 under the 2025 Act version.
    const apr = run({ ym: '2026-04', basic: 100000, details: { taxYear: '2026-27' } });
    expect(tds(apr)).toBe('10719.00');
    expect(sheet(apr)).toMatchObject({ law: 'it_act_2025', taxYear: '2026-27' });
    expect(apr.pins.current.versionIds).toContain('t.it.2026');
    expect(apr.pins.current.versionIds).not.toContain('t.it.2025');
  });
  it('March salary paid on 1 April 2026 is taxed under the 2025 Act (payment date decides)', () => {
    const r = run({
      ym: '2026-03',
      basic: 100000,
      period: { from: '2026-03-01', to: '2026-03-31', payDate: '2026-04-01' },
    });
    expect(sheet(r)).toMatchObject({ law: 'it_act_2025', taxYear: '2026-27' });
  });
  it('year-to-date figures of the old year in an April 2026 period block the calculation', () => {
    const r = run({ ym: '2026-04', basic: 100000, ytd: 1200000, details: { taxYear: '2025-26' } });
    expect(r.status).toBe('blocked');
    expect(codes(r)).toContain('TAX_YEAR_MISMATCH');
  });
});

describe('tax sheet structure', () => {
  it('both regimes, ordered typed lines with label keys, references and rule versions', () => {
    const r = run({ ym: '2026-10', regime: 'old', basic: 100000, ytd: 600000, ytdTds: 84264 });
    const s = sheet(r);
    expect(s.format).toBe('solarhr.taxsheet/1');
    expect(s.regimes.map((x) => x.regime)).toEqual(['new', 'old']);
    const keys = s.regimes[1]?.lines.map((l) => l.key);
    expect(keys).toEqual([
      'salary.current.ytd',
      'salary.current.this_period',
      'salary.current.projected',
      'salary.gross',
      'deduction.professional_tax',
      'salary.net',
      'deduction.standard',
      'deduction.total',
      'income.taxable',
      'tax.slab',
      'tax.rebate',
      'tax.surcharge',
      'tax.cess',
      'tax.total',
      'tax.annual',
    ]);
    for (const l of [...s.regimes.flatMap((x) => x.lines), ...s.tds.lines]) {
      expect(l.labelKey).toMatch(/^tax\.sheet\./);
      expect(typeof l.amount).toBe('bigint');
    }
    expect(s.tds.lines.map((l) => l.key)).toEqual([
      'tds.annual_tax',
      'tds.deducted_here',
      'tds.remaining',
      'tds.instalment',
      'tds.this_period',
    ]);
    expect(s.tds.lines.at(-1)?.reference).toEqual({ law: 'it_act_2025', section: 'S-INV-25' });
    expect(s.versionIds).toContain('t.it.2026');
    expect(s.monthRecord).toEqual({
      periodFrom: '2026-10-01',
      taxableSalary: rs(100000),
      hraReceived: 0n,
      basicSalary: rs(100000),
      professionalTax: 0n,
      tds: rs(14044),
      regime: 'old',
    });
    // Same inputs, fresh book: byte-identical sheet.
    const again = computeEmployee(
      frozenBook(),
      input({
        ym: '2026-10',
        regime: 'old',
        basic: 100000,
        ytd: 600000,
        ytdTds: 84264,
      }),
      { taxCalculator: salaryTaxCalculator },
    );
    expect(again.taxSheet).toEqual(s);
  });

  it('the tax year end comes from the pack when the input omits it', () => {
    const r = run({ ym: '2026-10', basic: 100000 });
    expect(r.facts.tax?.periodsRemainingAfterThis).toBe('5');
    expect(month('2026-10').from).toBe('2026-10-01');
  });
});
