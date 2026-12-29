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
    offWeeks: [{ minutes: 480, claims: 0, earlierClaims: 1, paidDailyMinutes: 0 }],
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
/*
 * By hand: the statutory figure of eight hours on ₹26,000 is 26,000 / 26 / 8 = ₹125 an hour, twice
 * that for eight hours: ₹2,000. October paid the Sunday one extra day's wage as holiday work,
 * ₹1,000. November's top-up is therefore ₹1,000, and the two together are the ₹2,000.
 */
describe('a week straddling two periods', () => {
  it('pays in November what October’s holiday pay left of the top-up', () => {
    const sunday = priceExtras({ ...input, statutory: null, holidayClaims: 1 });
    expect(sunday.map((x) => [x.earning.code, x.earning.amount])).toEqual([
      ['ot.holiday_work', 100_000n],
    ]);
    const november = priceExtras(input);
    expect(november.map((x) => [x.earning.code, x.earning.amount])).toEqual([
      ['ot.overtime', 100_000n],
    ]);
    expect(compareOvertime(input, november)).toMatchObject({
      statutoryPaise: 200_000n,
      overtimePaise: 100_000n,
      coveredPaise: 100_000n,
      differencePaise: 0n,
    });
  });

  it('pays both where the company pays both', () => {
    const both = { ...input, statutory: { ...input.statutory!, weeklyOffMoney: 'both' as const } };
    expect(priceExtras(both)[0]?.earning.amount).toBe(200_000n);
  });
});
