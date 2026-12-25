import { describe, expect, it } from 'vitest';
import { evaluateLateness, splitDeduction, type LateDay, type LateRule } from './late';

const rule: LateRule = {
  every: 3,
  allowance: 3,
  counting: 'after_allowance',
  includeEarlyExit: false,
  deductionMilli: 500,
  leaveTypeCode: 'CL',
  month: 'calendar',
};

const late = (day: number, flags: string[] = []): LateDay => ({
  date: `2026-09-${String(day).padStart(2, '0')}`,
  flags: ['late', ...flags],
  lateMinutes: 20,
  earlyMinutes: 0,
});
const lates = (n: number) => Array.from({ length: n }, (_, i) => late(i + 1));

describe('late arrivals', () => {
  it('lets the allowance go free and charges each further group', () => {
    expect(evaluateLateness(lates(5), rule).due).toEqual([]);
    const six = evaluateLateness(lates(6), rule);
    expect(six.arrivals.map((a) => a.state)).toEqual([
      'within_allowance',
      'within_allowance',
      'within_allowance',
      'counted',
      'counted',
      'triggered',
    ]);
    expect(six.due).toEqual([
      {
        ordinal: 1,
        date: '2026-09-06',
        arrivalDates: ['2026-09-04', '2026-09-05', '2026-09-06'],
        allowanceDates: ['2026-09-01', '2026-09-02', '2026-09-03'],
        milliDays: 500,
        leaveTypeCode: 'CL',
      },
    ]);
    expect(evaluateLateness(lates(9), rule).due.map((d) => d.date)).toEqual([
      '2026-09-06',
      '2026-09-09',
    ]);
  });

  it('can instead count every arrival once the allowance is passed', () => {
    const all = { ...rule, counting: 'all_once_exceeded' as const };
    expect(evaluateLateness(lates(3), all).due).toEqual([]);
    // The fourth passes the allowance, so the first three now count.
    const four = evaluateLateness(lates(4), all);
    expect(four.due).toEqual([
      {
        ordinal: 1,
        date: '2026-09-04',
        arrivalDates: ['2026-09-01', '2026-09-02', '2026-09-03'],
        // All four counted once the allowance was passed; none stayed inside it.
        allowanceDates: [],
        milliDays: 500,
        leaveTypeCode: 'CL',
      },
    ]);
    expect(evaluateLateness(lates(6), all).due.map((d) => d.date)).toEqual([
      '2026-09-04',
      '2026-09-06',
    ]);
  });

  it('does not count a corrected day, a half-day-leave day or a day already half for lateness', () => {
    const days = [
      ...lates(5),
      late(6, ['regularised']),
      late(7, ['half_day_leave']),
      late(8, ['half_day_late']),
    ];
    const result = evaluateLateness(days, rule);
    expect(result.due).toEqual([]);
    expect(result.arrivals.slice(5).map((a) => [a.state, a.reason])).toEqual([
      ['not_counted', 'regularised'],
      ['not_counted', 'half_day_leave'],
      ['not_counted', 'half_day'],
    ]);
  });

  it('counts early departures only when the company says so', () => {
    const days: LateDay[] = [
      ...lates(5),
      { date: '2026-09-10', flags: ['early_leaving'], lateMinutes: 0, earlyMinutes: 30 },
    ];
    expect(evaluateLateness(days, rule).due).toEqual([]);
    expect(evaluateLateness(days, { ...rule, includeEarlyExit: true }).due).toHaveLength(1);
  });

  it('judges each arrival by the rule in force on its date', () => {
    // From the 5th a group is four arrivals and costs a day of earned leave.
    const changed = { ...rule, every: 4, deductionMilli: 1000, leaveTypeCode: 'EL' };
    const ruleOn = (date: string) => (date < '2026-09-05' ? rule : changed);
    const result = evaluateLateness(lates(7), ruleOn);
    expect(result.due).toEqual([
      expect.objectContaining({
        date: '2026-09-07',
        arrivalDates: ['2026-09-04', '2026-09-05', '2026-09-06', '2026-09-07'],
        milliDays: 1000,
        leaveTypeCode: 'EL',
      }),
    ]);
    // Switched off from the 5th: nothing after it counts.
    const off = evaluateLateness(lates(7), (date) => (date < '2026-09-05' ? rule : null));
    expect(off.due).toEqual([]);
    expect(off.arrivals.slice(4).map((a) => a.reason)).toEqual(['no_rule', 'no_rule', 'no_rule']);
  });

  it('never puts an arrival a decision holds into a second group', () => {
    const two = { ...rule, allowance: 2, every: 2 };
    // The 3rd and 4th are held; the 1st has since turned out late, and the 5th and 6th followed.
    const spent = ['2026-09-03', '2026-09-04'];
    const open = evaluateLateness(
      [1, 2, 3, 4, 5, 6].map((d) => late(d)),
      two,
      spent,
    );
    expect(open.due.map((d) => d.arrivalDates)).toEqual([['2026-09-05', '2026-09-06']]);
    expect(open.arrivals.map((a) => a.reason)).toEqual([
      null,
      null,
      'already_deducted',
      'already_deducted',
      null,
      null,
    ]);
    // Held arrivals take no free place either, and once all are held nothing is left.
    const again = evaluateLateness(
      [1, 2, 3, 4, 5, 6].map((d) => late(d)),
      two,
      [...spent, '2026-09-05', '2026-09-06'],
    );
    expect(again.due).toEqual([]);
  });

  it('keeps counting held arrivals towards an allowance that brings everything in once passed', () => {
    const all = { ...rule, allowance: 2, every: 2, counting: 'all_once_exceeded' as const };
    const open = evaluateLateness(
      [1, 2, 3, 4].map((d) => late(d)),
      all,
      ['2026-09-03', '2026-09-04'],
    );
    expect(open.due.map((d) => [d.date, d.arrivalDates])).toEqual([
      ['2026-09-03', ['2026-09-01', '2026-09-02']],
    ]);
  });

  it('is off with no group size', () => {
    expect(evaluateLateness(lates(10), { ...rule, every: 0 }).due).toEqual([]);
  });

  it('takes leave first and loss of pay for what the balance cannot cover', () => {
    expect(splitDeduction(500, 2000)).toEqual({ leaveMilli: 500, lopMilli: 0 });
    expect(splitDeduction(500, 250)).toEqual({ leaveMilli: 250, lopMilli: 250 });
    expect(splitDeduction(500, 0)).toEqual({ leaveMilli: 0, lopMilli: 500 });
    expect(splitDeduction(500, -1000)).toEqual({ leaveMilli: 0, lopMilli: 500 });
  });
});
