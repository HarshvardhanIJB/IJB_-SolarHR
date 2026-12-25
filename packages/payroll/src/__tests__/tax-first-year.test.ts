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

describe('first run in month 11 with the earlier months of the year unknown', () => {
  it('February: rent of the unknown months stays out of the HRA test, and the run blocks', () => {
    // Before the fix: one stretch April–March, rent 1,44,000 against HRA 40,000 and basic
    // 1,00,000 of February–March → limbs 40,000 / 1,36,000 / 35,000 → 35,000 (too much), and only
    // a warning. Now: stretch February–March only, rent 24,000 − 8,000 = 16,000 binds → 16,000;
    // rent is declared for 10 months with no HRA or salary on record, so the run blocks.
    expect(line(feb, 'exempt.hra.1')).toBe('16000.00');
    expect(params(feb, 'exempt.hra.1')).toMatchObject({ from: '2027-02', months: '2' });
    expect(feb.status).toBe('blocked');
    expect(feb.issues.find((i) => i.code === 'TAX_HISTORY_INCOMPLETE')).toEqual({
      code: 'TAX_HISTORY_INCOMPLETE',
      severity: 'blocking',
      params: { months: '10', rentMonths: '10' },
    });
    // Car and allowances count every month with this employer: 12 × 2,000 = 24,000 and
    // min(6,000, 200 × 2 × 12 = 4,800) = 4,800 (unchanged).
    expect(line(feb, 'perquisite.motor_car')).toBe('24000.00');
    expect(line(feb, 'exempt.allowances')).toBe('4800.00');
  });

  it('March, with only February on record: the same months as February, still blocked', () => {
    // Before the fix: April–January dropped out once February was on record: car 4,000,
    // allowances 800, HRA 16,000 and no warning. Now April–January are inferred again.
    expect(line(mar, 'exempt.hra.1')).toBe('16000.00');
    expect(line(mar, 'perquisite.motor_car')).toBe('24000.00');
    expect(line(mar, 'exempt.allowances')).toBe('4800.00');
    expect(mar.status).toBe('blocked');
    expect(mar.issues.find((i) => i.code === 'TAX_HISTORY_INCOMPLETE')?.params).toEqual({
      months: '10',
      rentMonths: '10',
    });
  });

  it('with every earlier month on record, nothing blocks and rent counts for the whole year', () => {
    // April–January recorded at HRA 20,000 and basic 50,000: stretch April–March, HRA 2,40,000,
    // basic 6,00,000, rent 1,44,000 → limbs 2,40,000 / 1,44,000 − 48,000 = 96,000 / 2,10,000 →
    // 96,000.
    const earlier: TaxMonthRecord[] = Array.from({ length: 10 }, (_, k) => ({
      ...febRecord,
      periodFrom: `${k < 9 ? '2026' : '2027'}-${String(((k + 3) % 12) + 1).padStart(2, '0')}-01`,
      tds: 0n,
    }));
    const r = run(input('2027-02', earlier));
    expect(r.issues.map((i) => i.code)).not.toContain('TAX_HISTORY_INCOMPLETE');
    expect(r.status).toBe('ok');
    expect(line(r, 'exempt.hra.1')).toBe('96000.00');
    expect(params(r, 'exempt.hra.1')).toMatchObject({ from: '2026-04', months: '12' });
  });

  it('rent declared only from the first month on record does not block', () => {
    const r = run({
      ...input('2027-02'),
      tax: {
        ...input('2027-02').tax,
        details: {
          ...DECLARED,
          rent: [{ from: '2027-02-01', to: '2027-03-31', monthlyRent: rs(12000), city: 'zcity' }],
        },
      },
    });
    expect(r.issues.find((i) => i.code === 'TAX_HISTORY_INCOMPLETE')?.severity).toBe('warning');
    expect(line(r, 'exempt.hra.1')).toBe('16000.00');
  });
});
