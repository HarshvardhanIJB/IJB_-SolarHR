import { describe, expect, it } from 'vitest';
import { roundOvertimeMinutes, statutoryMinutes, weekOf } from './statutory';

const RULE = {
  dailyMinutes: 480,
  weeklyMinutes: 2880,
  halfHourFromMinutes: 15,
  hourAboveMinutes: 30,
};

describe('statutory overtime minutes', () => {
  it('rounds only the fraction of an hour: 15 to 30 minutes is a half, over 30 an hour', () => {
    const rounded = [0, 14, 15, 30, 31, 59, 60, 74, 75, 90, 91].map((m) =>
      roundOvertimeMinutes(m, RULE),
    );
    expect(rounded).toEqual([0, 0, 30, 30, 60, 60, 60, 60, 90, 90, 120]);
  });

  it('starts a week at midnight on Saturday', () => {
    expect(weekOf('2026-10-10')).toEqual({ from: '2026-10-04', to: '2026-10-10' });
    expect(weekOf('2026-10-11')).toEqual({ from: '2026-10-11', to: '2026-10-17' });
  });

  it('says a week ran past its hours even where none of it was approved', () => {
    const days = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'].map(
      (date) => ({ date, workedMinutes: 600, approvedMinutes: 0, weeklyOff: false }),
    );
    const result = statutoryMinutes(days, { from: '2026-09-26', to: '2026-10-25' }, RULE);
    expect(result.minutes).toBe(0);
    expect(result.weeks[0]).toMatchObject({ pastWeeklyHours: true, workedMinutes: 3000 });
  });
});
