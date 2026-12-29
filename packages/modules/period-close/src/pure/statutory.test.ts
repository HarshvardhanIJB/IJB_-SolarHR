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
      (date) => ({ date, workedMinutes: 600, approvedMinutes: 0, dayOff: false }),
    );
    const result = statutoryMinutes(days, { from: '2026-09-26', to: '2026-10-25' }, RULE);
    expect(result.minutes).toBe(0);
    expect(result.weeks[0]).toMatchObject({ pastWeeklyHours: true, workedMinutes: 3000 });
  });

  it('says what a day off before the period adds to it, in a week that straddles its start', () => {
    // Sunday the 25th, eight hours approved, closes one period; six days of eight open the next.
    const days = ['25', '26', '27', '28', '29', '30', '31'].map((d, i) => ({
      date: `2026-10-${d}`,
      workedMinutes: 480,
      approvedMinutes: i === 0 ? 480 : 0,
      dayOff: i === 0,
    }));
    const next = statutoryMinutes(days, { from: '2026-10-26', to: '2026-11-25' }, RULE);
    expect(next).toMatchObject({ minutes: 480, offDayMinutes: 480, carriedMinutes: 480 });
  });

  it('pays a leaver’s weekly top-up with their last month, though the week ends after it', () => {
    // The period ends on Friday the 23rd and so does the job; the week runs to Saturday. Sunday of
    // eight hours approved and five days of nine: 53 hours, five over 48, all of it the top-up.
    const days = ['18', '19', '20', '21', '22', '23'].map((d, i) => ({
      date: `2026-10-${d}`,
      workedMinutes: i === 0 ? 480 : 540,
      approvedMinutes: i === 0 ? 480 : 0,
      dayOff: i === 0,
    }));
    const period = { from: '2026-09-26', to: '2026-10-23' };
    expect(statutoryMinutes(days, period, RULE).minutes).toBe(0);
    const leaver = statutoryMinutes(days, period, RULE, '2026-10-23');
    expect(leaver.minutes).toBe(300);
    expect(leaver.weeks[0]).toMatchObject({ topUpMinutes: 300, paidOn: '2026-10-23' });
  });

  it('says week by week what the days off added, so holiday pay meets only its own week', () => {
    // A public holiday of eight hours on Monday the 5th in a week of forty: nothing added. Sunday
    // the 11th, eight hours, then six days of eight: fifty-six, eight over, all from the Sunday.
    const work = (date: string, dayOff: boolean, approved: number) => ({
      date: `2026-10-${date}`,
      workedMinutes: 480,
      approvedMinutes: approved,
      dayOff,
    });
    const days = [
      work('05', true, 480),
      ...['06', '07', '08', '09'].map((d) => work(d, false, 0)),
      work('11', true, 480),
      ...['12', '13', '14', '15', '16', '17'].map((d) => work(d, false, 0)),
    ];
    const result = statutoryMinutes(days, { from: '2026-09-26', to: '2026-10-25' }, RULE);
    expect(result).toMatchObject({ minutes: 480, offDayMinutes: 480 });
    expect(result.offWeeks).toEqual([
      { from: '2026-10-11', minutes: 480, dates: ['2026-10-11'], carriedDates: [] },
    ]);
  });
});
