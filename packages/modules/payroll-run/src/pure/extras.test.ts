import type { PayrollPolicy } from '@solarhr/payroll';
import { statutoryBook } from '@solarhr/rules/packs';
import { describe, expect, it } from 'vitest';
import {
  comparisonStanding,
  compareOvertime,
  latestByRun,
  overtimeWageMissing,
  priceExtras,
  type ExtrasInput,
} from './extras';

/*
 * Overtime on a payslip, for invented wages of ₹26,000 a month in Maharashtra, whose Shops Act
 * figure divides by 26 days of nine hours: ₹222.22 an hour at twice. The Labour Codes' floor for an
 * eligible person divides by eight: ₹250 an hour.
 */

const base: ExtrasInput = {
  book: statutoryBook(),
  scope: { country: 'IN', state: 'MH' },
  payDate: '2026-11-07',
  policy: { formulas: { averageDailyWage: 'round_rupee(wage / days)' } } as PayrollPolicy,
  ordinaryWage: 2_600_000n,
  codeWage: 2_600_000n,
  overtimeMinutes: 600,
  holidayClaims: 0,
  overtimeCategory: 'other',
  holidayWorkCategory: 'other',
};
/** The statutory figures of an eligible person, with nothing statutory made binding. */
const figures = {
  minutes: 600,
  offDayMinutes: 0,
  basis: 'daily' as const,
  multipleHundredths: 200,
  rateMultipleHundredths: 200,
  dayDivisor: 26,
  dailyMinutes: 480,
  weeklyOffMoney: 'larger' as const,
  statutoryFloor: false,
  statutoryHours: false,
  versionIds: ['worker_protection'],
};
const floored = { ...figures, statutoryFloor: true };
const lines = (input: ExtrasInput) =>
  priceExtras(input).map((x) => [x.earning.code, x.earning.labelKey, x.earning.amount]);

describe('overtime on the payslip', () => {
  it('pays someone classed eligible exactly as before while nothing statutory binds', () => {
    // The whole priced result, working and rule versions too, is what anyone unclassed gets.
    for (const overtimeMinutes of [0, 600, 720])
      for (const holidayClaims of [0, 1]) {
        const input = { ...base, overtimeMinutes, holidayClaims, offDayClaims: holidayClaims };
        expect(priceExtras({ ...input, statutory: figures })).toEqual(priceExtras(input));
      }
    expect(lines(base)).toEqual([['ot.overtime', 'Overtime', 222_200n]]);
  });

  it('still tells HR what the statute would give, beside what was paid', () => {
    const input = { ...base, statutory: figures };
    expect(compareOvertime(input, priceExtras(input))).toMatchObject({
      overtimePaise: 222_200n,
      statutoryPaise: 250_000n,
      paidMinutes: 600,
      statutoryMinutes: 600,
    });
    expect(compareOvertime(base, priceExtras(base))).toBeNull();
  });

  it('does not let holiday pay for other hours hide a shortfall', () => {
    // Eight statutory weekday hours: ₹2,000, and ₹1,778 paid. A separate Sunday of eight hours in a
    // forty-hour week adds no statutory minutes, only holiday pay: ₹222 is still short.
    const input = {
      ...base,
      overtimeMinutes: 480,
      holidayClaims: 1,
      offDayClaims: 1,
      statutory: { ...figures, minutes: 480, offDayMinutes: 0 },
    };
    const compared = compareOvertime(input, priceExtras(input))!;
    expect(compared.offDayHolidayPaise).toBeGreaterThan(0n);
    expect(compared).toMatchObject({
      overtimePaise: 177_800n,
      statutoryPaise: 200_000n,
      coveredPaise: 0n,
      differencePaise: 22_200n,
    });
  });

  it('never lets a public holiday’s pay cancel another week’s statutory overtime', () => {
    // A holiday of eight hours in a week of forty is paid ₹1,000 as holiday work and adds nothing.
    // A Sunday of eight in a week of fifty-six, taken as comp off, adds eight hours: ₹2,000.
    const input = {
      ...base,
      overtimeMinutes: 0,
      holidayClaims: 1,
      offDayClaims: 1,
      statutory: {
        ...floored,
        minutes: 480,
        offDayMinutes: 480,
        offWeeks: [{ minutes: 480, claims: 0, earlierClaims: 0, paidDailyMinutes: 0 }],
      },
    };
    const priced = priceExtras(input);
    expect(lines(input)).toEqual([
      ['ot.overtime', 'Overtime (statutory, daily basis)', 200_000n],
      ['ot.holiday_work', 'Work on a holiday', 100_000n],
    ]);
    expect(compareOvertime(input, priced)).toMatchObject({
      coveredPaise: 0n,
      differencePaise: 0n,
    });
  });

  it('with the floor on, pays twice the hourly wage where the company figure is under it', () => {
    expect(lines({ ...base, statutory: floored })).toEqual([
      ['ot.overtime', 'Overtime (statutory, daily basis)', 250_000n],
    ]);
    // Twelve hours by the company count: ₹2,667, over the statutory ₹2,500.
    expect(lines({ ...base, overtimeMinutes: 720, statutory: floored })).toEqual([
      ['ot.overtime', 'Overtime (company rate)', 266_700n],
    ]);
    expect(
      lines({
        ...base,
        overtimeMinutes: 0,
        statutory: { ...floored, minutes: 480, basis: 'weekly' },
      }),
    ).toEqual([['ot.overtime', 'Overtime (statutory, weekly basis)', 200_000n]]);
  });

  it('with statutory hours on, applies the company formula to those hours', () => {
    // Eight statutory hours in place of the company's ten: ₹222.22 x 8, to the rupee.
    expect(
      lines({ ...base, statutory: { ...figures, statutoryHours: true, minutes: 480 } }),
    ).toEqual([['ot.overtime', 'Overtime (statutory hours)', 177_800n]]);
  });

  it('never pays a weekly-off hour twice, and the two lines together are not under the floor', () => {
    const input = {
      ...base,
      overtimeMinutes: 0,
      holidayClaims: 1,
      offDayClaims: 1,
      statutory: {
        ...floored,
        minutes: 480,
        offDayMinutes: 480,
        offWeeks: [{ minutes: 480, claims: 1, earlierClaims: 0, paidDailyMinutes: 0 }],
      },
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

describe('someone the statutory figure cannot be worked out for', () => {
  it('cannot be paid where the floor binds, and can where it does not', () => {
    const none = { ...base, codeWage: 0n };
    expect(overtimeWageMissing({ ...none, statutory: floored })).toBe(true);
    expect(overtimeWageMissing({ ...none, statutory: figures })).toBe(false);
    expect(overtimeWageMissing({ ...base, statutory: floored })).toBe(false);
    expect(overtimeWageMissing({ ...none, statutory: { ...floored, minutes: 0 } })).toBe(false);
  });

  it('is named as not compared, never left out without a word', () => {
    const row = { eligible: true, compared: false, statutoryMinutes: 120, overtimeMinutes: 0 };
    expect(comparisonStanding(row)).toBe('not_compared');
    expect(comparisonStanding({ ...row, compared: true })).toBe('compared');
    expect(comparisonStanding({ ...row, statutoryMinutes: 0 })).toBeNull();
    expect(comparisonStanding({ ...row, eligible: false })).toBeNull();
  });
});

describe('a person worked out by two runs of a period', () => {
  it('is answered by the run made last, whatever order the rows come in', () => {
    const rows = [
      { personId: 'p1', runId: 'second', amount: 2 },
      { personId: 'p1', runId: 'first', amount: 1 },
    ];
    expect(latestByRun(rows, ['first', 'second'])).toEqual([rows[0]]);
    expect(latestByRun([...rows].reverse(), ['first', 'second'])).toEqual([rows[0]]);
  });
});

describe('a month whose overtime figures were rejected', () => {
  it('pays no overtime by either count, though the statute’s figure is still compared', () => {
    for (const choice of [
      floored,
      { ...figures, statutoryHours: true },
      { ...floored, statutoryHours: true },
    ]) {
      const input = { ...base, overtimeMinutes: 0, statutory: { ...choice, rejected: true } };
      expect(priceExtras(input)).toEqual([]);
      expect(compareOvertime(input, [])).toMatchObject({
        overtimePaise: 0n,
        statutoryPaise: 250_000n,
      });
    }
  });
});
