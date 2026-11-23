import { describe, expect, it } from 'vitest';
import {
  addMonths,
  attendancePeriodsFor,
  daysAfterCutOff,
  halfYearStart,
  monthsBetween,
  payDateFor,
  payMonthOfAttendance,
  payPeriodOf,
} from './calendar';

/*
 * The pay calendar across month ends, year ends and a cut-off attendance cycle (26th to 25th). Every
 * date is fixed; nothing reads a clock.
 */

describe('pay months', () => {
  it('adds and measures months across a year end', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2026-03', -15)).toBe('2024-12');
    expect(monthsBetween('2026-11', '2027-02')).toBe(3);
    expect(monthsBetween('2027-02', '2026-11')).toBe(-3);
  });

  it('gives the first and last day of every month, leap years included', () => {
    expect(payPeriodOf('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(payPeriodOf('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(payPeriodOf('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(payPeriodOf('2026-04')).toEqual({ from: '2026-04-01', to: '2026-04-30' });
  });
});

describe('pay date', () => {
  const march = payPeriodOf('2027-03');
  it('falls on the last day, a day of the month, or some days after the period ends', () => {
    expect(payDateFor({ kind: 'last_day' }, march)).toBe('2027-03-31');
    expect(payDateFor({ kind: 'day_of_month', day: 28 }, march)).toBe('2027-03-28');
    expect(payDateFor({ kind: 'days_after_end', days: 5 }, march)).toBe('2027-04-05');
    // Across a year end.
    expect(payDateFor({ kind: 'days_after_end', days: 3 }, payPeriodOf('2026-12'))).toBe(
      '2027-01-03',
    );
    // A day of the month that February does not have is capped by the rule itself (1 to 28).
    expect(payDateFor({ kind: 'day_of_month', day: 28 }, payPeriodOf('2027-02'))).toBe(
      '2027-02-28',
    );
  });
});

describe('the attendance period a pay month reads', () => {
  // The cut-off cycle: a period runs from the 26th to the 25th.
  const periods = [
    { from: '2026-12-26', to: '2027-01-25' },
    { from: '2027-01-26', to: '2027-02-25' },
    { from: '2027-02-26', to: '2027-03-25' },
    { from: '2027-03-26', to: '2027-04-25' },
  ];

  it('is the one whose last day falls in the pay month', () => {
    expect(attendancePeriodsFor(periods, '2027-03', 'period_ending_in_month')).toEqual([
      periods[2],
    ]);
    expect(attendancePeriodsFor(periods, '2027-01', 'period_ending_in_month')).toEqual([
      periods[0],
    ]);
    expect(payMonthOfAttendance(periods[0]!, 'period_ending_in_month')).toBe('2027-01');
  });

  it('can instead be the one whose first day falls in the pay month', () => {
    expect(attendancePeriodsFor(periods, '2027-03', 'period_starting_in_month')).toEqual([
      periods[3],
    ]);
    expect(payMonthOfAttendance(periods[0]!, 'period_starting_in_month')).toBe('2026-12');
  });

  it('is the calendar month itself when the cycle is the calendar month', () => {
    const calendar = [{ from: '2027-03-01', to: '2027-03-31' }];
    expect(attendancePeriodsFor(calendar, '2027-03', 'period_ending_in_month')).toEqual(calendar);
    expect(daysAfterCutOff(payPeriodOf('2027-03'), calendar[0]!)).toBe(0);
  });

  it('pays the days after the cut-off as present: 26 to 31 March are six days', () => {
    expect(daysAfterCutOff(payPeriodOf('2027-03'), periods[2]!)).toBe(6);
    expect(daysAfterCutOff(payPeriodOf('2027-02'), periods[1]!)).toBe(3);
  });
});

describe('half years of the tax year', () => {
  it('starts on the first of April or the first of October, across the year end', () => {
    expect(halfYearStart('2026-04-15', '2026-04-01')).toBe('2026-04-01');
    expect(halfYearStart('2026-09-30', '2026-04-01')).toBe('2026-04-01');
    expect(halfYearStart('2026-10-01', '2026-04-01')).toBe('2026-10-01');
    expect(halfYearStart('2027-03-31', '2026-04-01')).toBe('2026-10-01');
    // The next tax year, read with the previous year's start.
    expect(halfYearStart('2027-04-02', '2026-04-01')).toBe('2027-04-01');
    // A date before the tax year it is given.
    expect(halfYearStart('2026-02-10', '2026-04-01')).toBe('2025-10-01');
  });
});
