import type { PayrollPolicy } from '@solarhr/payroll';
import { statutoryBook } from '@solarhr/rules/packs';
import { describe, expect, it } from 'vitest';
import { priceExtras, type ExtrasInput } from './extras';

/*
 * Overtime on a payslip, for invented wages of ₹26,000 a month in Maharashtra, whose Shops Act
 * figure divides by 26 days of nine hours: ₹222.22 an hour at twice. The Labour Codes' floor for an
 * eligible person divides by eight: ₹250 an hour.
 */

const base: ExtrasInput = {
  book: statutoryBook(),
  scope: { country: 'IN', state: 'MH' },
  payDate: '2026-11-07',
  policy: { formulas: { averageDailyWage: 'wage / days' } } as PayrollPolicy,
  ordinaryWage: 2_600_000n,
  codeWage: 2_600_000n,
  overtimeMinutes: 600,
  holidayClaims: 0,
  overtimeCategory: 'other',
  holidayWorkCategory: 'other',
};
const statutory = {
  minutes: 600,
  offDayMinutes: 0,
  basis: 'daily' as const,
  multipleHundredths: 200,
  dayDivisor: 26,
  dailyMinutes: 480,
  weeklyOffMoney: 'larger' as const,
  versionIds: ['worker_protection'],
};
const lines = (input: ExtrasInput) =>
  priceExtras(input).map((x) => [x.earning.code, x.earning.labelKey, x.earning.amount]);

describe('overtime on the payslip', () => {
  it('leaves someone unclassed or exempt exactly as before', () => {
    expect(lines(base)).toEqual([['ot.overtime', 'Overtime', 222_200n]]);
    expect(lines({ ...base, statutory: null, weeklyOffClaims: 0 })).toEqual(lines(base));
    expect(lines({ ...base, overtimeMinutes: 0 })).toEqual([]);
  });

  it('pays an eligible person twice the hourly wage where the company figure is under it', () => {
    expect(lines({ ...base, statutory })).toEqual([
      ['ot.overtime', 'Overtime (statutory, daily basis)', 250_000n],
    ]);
  });

  it('pays an eligible person the company figure where it gives more, and says so', () => {
    // Twelve hours by the company count: ₹2,667, over the statutory ₹2,500.
    expect(lines({ ...base, overtimeMinutes: 720, statutory })).toEqual([
      ['ot.overtime', 'Overtime (company rate)', 266_700n],
    ]);
  });

  it('pays statutory overtime where the grade policy counted nothing', () => {
    expect(
      lines({
        ...base,
        overtimeMinutes: 0,
        statutory: { ...statutory, minutes: 480, basis: 'weekly' },
      }),
    ).toEqual([['ot.overtime', 'Overtime (statutory, weekly basis)', 200_000n]]);
  });

  it('never pays a weekly-off hour twice, and the two lines together are not under the floor', () => {
    const input = {
      ...base,
      overtimeMinutes: 0,
      holidayClaims: 1,
      weeklyOffClaims: 1,
      statutory: { ...statutory, minutes: 480, offDayMinutes: 480 },
    };
    const paid = new Map(priceExtras(input).map((x) => [x.earning.code, x.earning.amount]));
    const holiday = paid.get('ot.holiday_work') ?? 0n;
    const floor = 200_000n;
    expect(holiday).toBeGreaterThan(0n);
    expect((paid.get('ot.overtime') ?? 0n) + holiday).toBe(holiday > floor ? holiday : floor);
    // Where the company pays both, the floor is paid beside the holiday line.
    const both = priceExtras({
      ...input,
      statutory: { ...input.statutory, weeklyOffMoney: 'both' },
    });
    expect(both.find((x) => x.earning.code === 'ot.overtime')?.earning.amount).toBe(floor);
  });
});
