import type { PayrollPolicy } from '@solarhr/payroll';
import { statutoryBook } from '@solarhr/rules/packs';
import { describe, expect, it } from 'vitest';
import { compareOvertime, priceExtras, type ExtrasInput } from './extras';

/*
 * A week that straddles two pay periods, with invented wages of ₹26,000: Sunday 25 October, eight
 * hours approved and paid as holiday work in October; six days of eight hours follow, so November
 * gets the week's eight hours over 48.
 */

const input: ExtrasInput = {
  book: statutoryBook(),
  scope: { country: 'IN', state: 'MH' },
  payDate: '2026-11-07',
  policy: { formulas: { averageDailyWage: 'round_rupee(wage / days)' } } as PayrollPolicy,
  ordinaryWage: 2_600_000n,
  codeWage: 2_600_000n,
  overtimeMinutes: 0,
  holidayClaims: 0,
  offDayClaims: 0,
  overtimeCategory: 'other',
  holidayWorkCategory: 'other',
  statutory: {
    minutes: 480,
    offDayMinutes: 480,
    carried: { minutes: 480, paidDailyMinutes: 0, claims: 1 },
    basis: 'weekly',
    multipleHundredths: 200,
    rateMultipleHundredths: 200,
    dayDivisor: 26,
    dailyMinutes: 480,
    weeklyOffMoney: 'larger',
    statutoryFloor: true,
    statutoryHours: false,
    versionIds: [],
  },
};
/** What October paid for that Sunday as holiday work. */
const sunday = priceExtras({ ...input, statutory: null, holidayClaims: 1 }).find(
  (x) => x.earning.code === 'ot.holiday_work',
)!.earning.amount;

describe('a week straddling two periods', () => {
  it('never pays the weekly-off hours twice: the top-up is less October’s holiday pay', () => {
    const floor = 200_000n;
    expect(sunday).toBeGreaterThan(0n);
    const november = priceExtras(input).find((x) => x.earning.code === 'ot.overtime');
    expect(sunday + (november?.earning.amount ?? 0n)).toBe(sunday > floor ? sunday : floor);
    const compared = compareOvertime(input, priceExtras(input))!;
    expect(compared.coveredPaise).toBe(sunday < floor ? sunday : floor);
  });

  it('pays both where the company pays both', () => {
    const both = { ...input, statutory: { ...input.statutory!, weeklyOffMoney: 'both' as const } };
    expect(priceExtras(both)[0]?.earning.amount).toBe(200_000n);
  });
});
