/**
 * The first year on this product: the first run computed is February 2027 (month 11 of 2026-27)
 * for an INVENTED employee paid by the same employer since 2024, with rent, a car and children
 * allowances declared for the whole year and no record of April–January. Frozen, INVENTED rule
 * book (fixtures/frozen-tax.ts): HRA least of HRA, rent − 8 % of basic, 35 % of basic outside
 * the listed cities; car ₹2,000 a month (employer, small, no driver); children education ₹200 a
 * child a month, two children. Old regime, state XB (no PT).
 *
 * Basic ₹50,000 and HRA ₹20,000 a month, rent ₹12,000 a month in "zcity" all year, education
 * allowance ₹6,000 declared for the year.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type TaxDetails,
  type TaxMonthRecord,
} from '../index';
import { POLICY, employee, fixedSalary, rs, show } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';

const book = frozenBook();

const DECLARED: TaxDetails = {
  rent: [{ from: '2026-04-01', to: '2027-03-31', monthlyRent: rs(12000), city: 'zcity' }],
  motorCar: { costBearer: 'employer', engineBand: 'small', withDriver: false, from: '2026-04-01' },
  allowances: { children: 2, educationAllowance: rs(6000), hostelAllowance: 0n },
};

function input(ym: string, months?: TaxMonthRecord[]): EmployeeInput {
  const base = employee(ym, {
    scope: { country: 'IN', state: 'XB', entity: 'INVCO' },
    salary: [fixedSalary({ basic: 50000, hra: 20000 })],
  });
  return {
    ...base,
    statutory: { ...base.statutory, minimumWage: null },
    tax: {
      regime: 'old',
      ageBand: 'below_60',
      resident: true,
      ytdTaxableSalary: months ? months.reduce((s, m) => s + m.taxableSalary, 0n) : 0n,
      ytdTds: months ? months.reduce((s, m) => s + m.tds, 0n) : 0n,
      details: { ...DECLARED, ...(months ? { months, regimeSoFar: 'old' } : {}) },
    },
    policy: POLICY,
  };
}

const run = (i: EmployeeInput) => computeEmployee(book, i, { taxCalculator: salaryTaxCalculator });
const line = (r: EmployeeResult, key: string) =>
  show(
    r.taxSheet?.regimes.find((x) => x.regime === 'old')?.lines.find((l) => l.key === key)?.amount ??
      -1n,
  );
const params = (r: EmployeeResult, key: string) =>
  r.taxSheet?.regimes.find((x) => x.regime === 'old')?.lines.find((l) => l.key === key)
    ?.labelParams;

const feb = run(input('2027-02'));
const febRecord = feb.taxSheet?.monthRecord as TaxMonthRecord;
const mar = run(input('2027-03', [febRecord]));

describe('first run in month 11 with the earlier months of the year unknown (today)', () => {
  it('February: rent of all 12 months against HRA and basic of 2 months', () => {
    // One stretch April–March: HRA 40,000 (Feb + projected Mar), basic 1,00,000, rent 1,44,000.
    // Limbs 40,000; 1,44,000 − 8,000 = 1,36,000; 35 % × 1,00,000 = 35,000 → 35,000.
    expect(line(feb, 'exempt.hra.1')).toBe('35000.00');
    expect(params(feb, 'exempt.hra.1')).toMatchObject({ from: '2026-04', months: '12' });
    // Car 12 months × 2,000 = 24,000; allowance min(6,000, 200 × 2 × 12 = 4,800) = 4,800.
    expect(line(feb, 'perquisite.motor_car')).toBe('24000.00');
    expect(line(feb, 'exempt.allowances')).toBe('4800.00');
    expect(feb.issues.find((i) => i.code === 'TAX_HISTORY_INCOMPLETE')).toMatchObject({
      severity: 'warning',
      params: { months: '10' },
    });
  });

  it('March, with February on record: April–January drop out of every count', () => {
    // Stretch February–March: rent 24,000 − 8,000 = 16,000 binds → 16,000.
    expect(line(mar, 'exempt.hra.1')).toBe('16000.00');
    expect(params(mar, 'exempt.hra.1')).toMatchObject({ from: '2027-02', months: '2' });
    // Car 2 × 2,000 = 4,000; allowance 200 × 2 × 2 = 800.
    expect(line(mar, 'perquisite.motor_car')).toBe('4000.00');
    expect(line(mar, 'exempt.allowances')).toBe('800.00');
    expect(mar.issues.map((i) => i.code)).not.toContain('TAX_HISTORY_INCOMPLETE');
  });
});
