/**
 * A salary component paid in full whatever the days (`prorate: false`, like a flat conveyance or
 * mobile allowance) on a one-off row (frozen INVENTED rule book, state XB, August 2026). A one-off
 * row arrives with every employed day as loss of pay: prorated components come to nil, but a flat
 * component is still paid in full, so an award paid off-cycle or as a supplementary one-off row
 * would also pay a second month of the flat allowances. The engine pays what its input says; the
 * payroll-run assembly decides what a one-off row's structure is (see its one-off tests). Invented
 * person and amounts.
 */
import { describe, expect, it } from 'vitest';
import {
  computeEmployee,
  salaryTaxCalculator,
  type EmployeeInput,
  type EmployeeResult,
  type SalaryVersion,
} from '../index';
import { employee, rs, show } from './fixtures/employees';
import { frozenBook } from './fixtures/frozen-book';

const book = frozenBook();

/** Basic ₹30,000 (prorated); conveyance ₹1,600 and mobile ₹500 paid in full whatever the days. */
function structure(flat: boolean): SalaryVersion {
  const pay = (category: string, prorate: boolean) => ({ category, prorate, taxable: true });
  return {
    effectiveFrom: '2024-01-01',
    components: [
      { name: 'basic', formula: 'basic_amount', pay: pay('basic', true) },
      { name: 'conveyance', formula: 'conveyance_amount', pay: pay('conveyance', !flat) },
      { name: 'mobile', formula: 'mobile_amount', pay: pay('other_allowances', !flat) },
    ],
    variables: {
      basic_amount: { type: 'money', value: rs(30000) },
      conveyance_amount: { type: 'money', value: rs(1600) },
      mobile_amount: { type: 'money', value: rs(500) },
    },
  };
}

function row(o: {
  period: EmployeeInput['period'];
  lopDays: string;
  award?: number;
  flat?: boolean;
}): EmployeeResult {
  const base = employee('2026-08', {
    scope: { country: 'IN', state: 'XB', entity: 'INVCO' },
    period: o.period,
    salary: [structure(o.flat ?? true)],
    time: { lopDays: o.lopDays },
  });
  return computeEmployee(
    book,
    {
      ...base,
      statutory: { ...base.statutory, minimumWage: null },
      oneOffEarnings: o.award
        ? [{ code: 'award', amount: rs(o.award), category: 'other_allowances', taxable: true }]
        : [],
    },
    { taxCalculator: salaryTaxCalculator },
  );
}

const earnings = (r: EmployeeResult) =>
  Object.fromEntries(
    r.lines.filter((l) => l.effect === 'earning').map((l) => [l.code, show(l.amount)]),
  );

const AUGUST = { from: '2026-08-01', to: '2026-08-31', payDate: '2026-08-31' };
const OFF_CYCLE = { from: '2026-08-20', to: '2026-08-20', payDate: '2026-08-20' };

describe('flat components on a one-off row (engine figures)', () => {
  it('the regular August row pays basic and both flat allowances: ₹32,100', () => {
    const r = row({ period: AUGUST, lopDays: '0' });
    expect(earnings(r)).toEqual({
      'earning.basic': '30000.00',
      'earning.conveyance': '1600.00',
      'earning.mobile': '500.00',
    });
    expect(show(r.totals.gross)).toBe('32100.00');
  });

  it('an off-cycle row on 20 Aug with a ₹10,000 award, structure as stored: the flat allowances are paid again', () => {
    // 1 day, 1 day of loss of pay: basic 30,000 × 0 / 1 = 0; conveyance and mobile in full.
    const r = row({ period: OFF_CYCLE, lopDays: '1', award: 10000 });
    expect(earnings(r)).toEqual({
      'earning.basic': '0.00',
      'earning.conveyance': '1600.00',
      'earning.mobile': '500.00',
      'oneoff.award': '10000.00',
    });
    expect(show(r.totals.gross)).toBe('12100.00');
  });

  it('a supplementary one-off row for August with the award, structure as stored: ₹2,100 paid twice', () => {
    const r = row({ period: AUGUST, lopDays: '31', award: 10000 });
    expect(show(r.totals.gross)).toBe('12100.00');
  });

  it('the same rows with every component prorated pay the award only: ₹10,000', () => {
    expect(
      show(row({ period: OFF_CYCLE, lopDays: '1', award: 10000, flat: false }).totals.gross),
    ).toBe('10000.00');
    expect(
      show(row({ period: AUGUST, lopDays: '31', award: 10000, flat: false }).totals.gross),
    ).toBe('10000.00');
  });

  it('a regular row with every day of August as loss of pay still pays the flat allowances: ₹2,100 (a question for the owner and the CA)', () => {
    const r = row({ period: AUGUST, lopDays: '31' });
    expect(earnings(r)).toEqual({
      'earning.basic': '0.00',
      'earning.conveyance': '1600.00',
      'earning.mobile': '500.00',
    });
    expect(show(r.totals.gross)).toBe('2100.00');
  });
});
