import { describe, expect, it } from 'vitest';
import { statutoryMinutes, type StatutoryWorkDay } from '@solarhr/module-period-close/client';
import { overtimeDue, statutoryOvertimePay } from '@solarhr/payroll';

/*
 * Statutory overtime worked by hand, from hours to rupees. Invented wages of ₹26,000 a month: ₹250 an
 * hour of overtime. October 2026: the 4th, 11th, 18th and 25th are Sundays.
 */

const RULE = {
  dailyMinutes: 480,
  weeklyMinutes: 2880,
  halfHourFromMinutes: 15,
  hourAboveMinutes: 30,
};
const RATE = {
  wagePaise: 2_600_000n,
  multipleHundredths: 200,
  dayDivisor: 26,
  dailyMinutes: 480,
};
const PERIOD = { from: '2026-09-26', to: '2026-10-25' };
const WEEKDAYS = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'];

const day = (
  date: string,
  hours: number,
  approvedHours = 0,
  weeklyOff = false,
): StatutoryWorkDay => ({
  date,
  workedMinutes: hours * 60,
  approvedMinutes: approvedHours * 60,
  dayOff: weeklyOff,
});

describe('statutory overtime, from hours to rupees', () => {
  it('five days of ten hours: the daily basis, ten hours, ₹2,500', () => {
    // Daily: 2 h over on each of five days = 10 h. Weekly: 50 - 48 = 2 h.
    const result = statutoryMinutes(
      WEEKDAYS.map((d) => day(d, 10, 2)),
      PERIOD,
      RULE,
    );
    expect(result.minutes).toBe(600);
    expect(result.weeks[0]).toMatchObject({
      dailyMinutes: 600,
      weeklyMinutes: 120,
      basis: 'daily',
    });
    expect(statutoryOvertimePay(RATE, result.minutes)).toBe(250_000n);
  });

  it('six days of eight hours and a Sunday: the weekly basis, eight hours, ₹2,000', () => {
    // Daily: nothing over 8 h. Weekly: 56 - 48 = 8 h, all of it approved for the Sunday.
    const days = [
      day('2026-10-04', 8, 8, true),
      ...WEEKDAYS.map((d) => day(d, 8)),
      day('2026-10-10', 8),
    ];
    const result = statutoryMinutes(days, PERIOD, RULE);
    expect(result).toMatchObject({ minutes: 480, offDayMinutes: 480 });
    expect(result.weeks[0]).toMatchObject({ basis: 'weekly', topUpMinutes: 480 });
    expect(statutoryOvertimePay(RATE, result.minutes)).toBe(200_000n);
  });

  it('pays the company formula where it gives more', () => {
    const statutory = statutoryOvertimePay(RATE, 600);
    expect(
      overtimeDue({
        companyPaise: 300_000n,
        companyOffDayPaise: 0n,
        statutory: { paise: statutory, offDayPaise: 0n },
        offDayHolidayPaise: 0n,
        weeklyOffMoney: 'larger',
      }),
    ).toMatchObject({ paise: 300_000n, basis: 'company' });
  });

  it('splits a week across two periods: each day where it falls, the top-up where the week ends', () => {
    // The week of Sunday 25 October: the Sunday closes one period, Monday to Saturday open the next.
    // Monday is ten hours, the other days eight: 58 hours, 10 over 48. The daily basis gives 2.
    const days = [
      day('2026-10-25', 8, 8, true),
      day('2026-10-26', 10, 2),
      ...['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31'].map((d) =>
        day(d, 8),
      ),
    ];
    expect(statutoryMinutes(days, PERIOD, RULE).minutes).toBe(0);
    const next = statutoryMinutes(days, { from: '2026-10-26', to: '2026-11-25' }, RULE);
    expect(next.days).toEqual([{ date: '2026-10-26', minutes: 120 }]);
    expect(next.minutes).toBe(600);
    expect(statutoryOvertimePay(RATE, next.minutes)).toBe(250_000n);
  });

  it('counts no more than was approved, and nothing where nothing was', () => {
    // Eleven hours worked and one approved: one hour, ₹250. The second day was never approved.
    const result = statutoryMinutes(
      [day('2026-10-05', 11, 1), day('2026-10-06', 11)],
      PERIOD,
      RULE,
    );
    expect(result.minutes).toBe(60);
    expect(statutoryOvertimePay(RATE, result.minutes)).toBe(25_000n);
  });
});
