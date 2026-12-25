/**
 * Tax that net pay cannot cover (frozen, INVENTED rule book; state XB; new regime 2026-27). The
 * year is run month by month the way the payroll-run service assembles it: year-to-date TDS is
 * the sum of earlier `tds` lines, and each month's carry-forwards are fed into the next month.
 * The tax taken over the year (`tds` lines plus any `carried.tds` recovery) must equal the year's
 * tax to the paisa: a shortfall is spread again by the next month's computation, never also
 * carried as a deduction. People and amounts are invented.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  computeSettlement,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type TaxMonthRecord,
} from '../index';
import { employee, fixedSalary, rs } from './fixtures/employees';
import { frozenAfterExit } from './fixtures/frozen-after-exit';
import { frozenBook } from './fixtures/frozen-book';
import { SETTLEMENT_POLICY, settlementBook } from './fixtures/frozen-settlement';
import { addYm } from './fixtures/tax-year';

const XB = { country: 'IN', state: 'XB', entity: 'INVCO' };
const calc = { taxCalculator: salaryTaxCalculator };
const book = frozenBook();
const MONTHS = Array.from({ length: 12 }, (_, k) => addYm('2026-04', k));

const taxTaken = (r: EmployeeResult) =>
  r.lines
    .filter((l) => l.code === 'tds' || l.code === 'carried.tds')
    .reduce((s, l) => s + l.amount, 0n);

/** ₹1,50,000 a month; in `lopMonth` 30 of 31 days are loss of pay. */
function year(lopMonth: string): EmployeeResult[] {
  const out: EmployeeResult[] = [];
  const records: TaxMonthRecord[] = [];
  let ytdSalary = 0n;
  let ytdTds = 0n;
  let carried: EmployeeInput['carryForwards'] = [];
  for (const ym of MONTHS) {
    const base = employee(ym, {
      scope: XB,
      salary: [fixedSalary({ basic: 150000 })],
      time: { lopDays: ym === lopMonth ? '30' : '0' },
      carryForwards: carried,
    });
    const r = computeEmployee(
      book,
      {
        ...base,
        statutory: { ...base.statutory, minimumWage: null },
        tax: {
          regime: 'new',
          ageBand: 'below_60',
          resident: true,
          ytdTaxableSalary: ytdSalary,
          ytdTds,
          details: {
            taxYear: '2026-27',
            ...(records.length > 0 ? { months: [...records], regimeSoFar: 'new' as const } : {}),
          },
        },
      },
      calc,
    );
    out.push(r);
    const rec = r.taxSheet?.monthRecord as TaxMonthRecord;
    records.push(rec);
    ytdSalary += rec.taxableSalary;
    ytdTds += r.lines.find((l) => l.code === 'tds')?.amount ?? 0n;
    carried = r.carryForwards.map((c) => ({ ...c, fromPeriod: `${ym}-01` }));
  }
  return out;
}

const shortfall = (r: EmployeeResult) =>
  BigInt(r.issues.find((i) => i.code === 'TDS_SHORTFALL')?.params.shortfall ?? '0');

describe('tax net pay cannot cover', () => {
  it('a short month mid-year: the year’s tax is taken exactly once, to the paisa', () => {
    const rs_ = year('2026-08');
    const aug = rs_[4] as EmployeeResult;
    expect(shortfall(aug) > 0n).toBe(true);
    expect(aug.carryForwards.filter((c) => c.code === 'tds')).toEqual([]);
    const last = rs_.at(-1)?.taxSheet;
    const annual = last?.regimes.find((x) => x.regime === 'new')?.annualTax;
    const taken = rs_.reduce((s, r) => s + taxTaken(r), 0n);
    expect(taken).toBe(annual);
    expect(rs_.some((r) => r.lines.some((l) => l.code === 'carried.tds'))).toBe(false);
    // The stored month record holds what was deducted, not what was computed.
    const augTds = aug.lines.find((l) => l.code === 'tds')?.amount ?? 0n;
    expect(aug.taxSheet?.monthRecord.tds).toBe(augTds);
  });

  it('a short March with nothing deducted earlier: the shortfall is reported, never carried', () => {
    // April–February paid at ₹1,50,000 with no TDS (e.g. pay before go-live); March 30 of 31 days
    // loss of pay. The whole year's tax falls due in March and net pay cannot cover it; nothing is
    // left to spread into, and carrying it would push this year's tax into the next year's April.
    const base = employee('2027-03', {
      scope: XB,
      salary: [fixedSalary({ basic: 150000 })],
      time: { lopDays: '30' },
    });
    const mar = computeEmployee(
      book,
      {
        ...base,
        statutory: { ...base.statutory, minimumWage: null },
        tax: {
          regime: 'new',
          ageBand: 'below_60',
          resident: true,
          ytdTaxableSalary: rs(150000 * 11),
          ytdTds: 0n,
          details: { taxYear: '2026-27' },
        },
      },
      calc,
    );
    const s = shortfall(mar);
    expect(s > 0n).toBe(true);
    expect(mar.carryForwards.filter((c) => c.code === 'tds')).toEqual([]);
    const annual = mar.taxSheet?.regimes.find((x) => x.regime === 'new')?.annualTax ?? 0n;
    expect(taxTaken(mar) + s).toBe(annual);
  });

  it('a carried tds from an earlier version is not deducted again', () => {
    const base = employee('2026-09', { scope: XB, salary: [fixedSalary({ basic: 150000 })] });
    const r = computeEmployee(
      book,
      {
        ...base,
        statutory: { ...base.statutory, minimumWage: null },
        carryForwards: [
          {
            code: 'tds',
            type: 'tds',
            amount: rs(5000),
            reason: 'NET_PAY_INSUFFICIENT',
            fromPeriod: '2026-08-01',
          },
        ],
      },
      calc,
    );
    expect(r.lines.find((l) => l.code === 'carried.tds')).toBeUndefined();
    expect(r.issues.map((i) => i.code)).toContain('TDS_CARRY_IGNORED');
  });

  it('a payment after exit smaller than the tax still due: no tax carried forward', () => {
    // Left 31 Jul after 4 months at ₹2,00,000 with nothing deducted; ₹20,000 bonus in November.
    // Year 8,20,000 → tax 36,750 > the payment, so it cannot be covered.
    const months: TaxMonthRecord[] = ['2026-04', '2026-05', '2026-06', '2026-07'].map((ym) => ({
      periodFrom: `${ym}-01`,
      taxableSalary: rs(200000),
      hraReceived: 0n,
      basicSalary: rs(200000),
      professionalTax: 0n,
      tds: 0n,
      regime: 'new',
    }));
    const base = employee('2026-11', { scope: XB });
    const r = computeEmployee(
      frozenBook([frozenAfterExit()]),
      {
        ...base,
        employment: { joiningDate: '2024-01-01', exitDate: '2026-07-31' },
        salary: [],
        statutory: { ...base.statutory, minimumWage: null },
        oneOffEarnings: [
          { code: 'bonus', amount: rs(20000), category: 'statutory_bonus', taxable: true },
        ],
        tax: {
          regime: 'new',
          ageBand: 'below_60',
          resident: true,
          ytdTaxableSalary: rs(800000),
          ytdTds: 0n,
          details: { regimeSoFar: 'new', months },
        },
        afterExit: { panOnRecord: true },
      },
      calc,
    );
    expect(r.carryForwards.filter((c) => c.code === 'tds')).toEqual([]);
    expect(shortfall(r) > 0n).toBe(true);
    expect(r.issues.map((i) => i.code)).toContain('AFTER_EXIT_TAX_TAKES_ALL');
  });

  it('a settlement whose final pay cannot cover the tax: the tax is not counted as recoverable', () => {
    // Last day 2 Nov 2026 (2 of 30 days of ₹50,000), ₹35 lakh earlier this year, nothing deducted.
    const e = employee('2026-11', {
      employeeId: 'INV-299',
      scope: XB,
      employment: { joiningDate: '2023-04-01' },
      salary: [fixedSalary({ basic: 30000, special: 20000 }, '2023-04-01')],
    });
    const r = computeSettlement(settlementBook(), {
      base: {
        ...e,
        statutory: { ...e.statutory, minimumWage: null },
        tax: { ...e.tax, ytdTaxableSalary: rs(3500000), ytdTds: 0n },
      },
      reason: 'resignation',
      lastWorkingDay: '2026-11-02',
      isFixedTerm: false,
      notice: { requiredDays: 30, servedDays: 30 },
      leave: [],
      bonusMonths: null,
      heldSalary: [],
      recoveries: [],
      policy: SETTLEMENT_POLICY,
    });
    expect(shortfall(r.engine) > 0n).toBe(true);
    expect(r.engine.carryForwards.filter((c) => c.code === 'tds')).toEqual([]);
    expect(r.totals.recoverable).toBe(0n);
  });
});
