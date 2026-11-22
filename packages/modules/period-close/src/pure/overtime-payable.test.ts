import { describe, expect, it } from 'vitest';
import {
  computeOvertime,
  computePayableDays,
  flagOvertimeLimit,
  limitWindow,
  roundMinutes,
  toTimeInput,
  type OvertimeDayInput,
  type PayableInput,
} from './index';

// Test policies are fixtures: the real values live in the seeded company pack.
const policy = {
  eligible: true,
  minMinutes: 30,
  roundingMinutes: 15,
  roundingMode: 'down' as const,
};
const day = (
  date: string,
  worked: number,
  extra: Partial<OvertimeDayInput> = {},
): OvertimeDayInput => ({
  date,
  dayType: 'working',
  expectedMinutes: 480,
  workedMinutes: worked,
  ...extra,
});

describe('overtime', () => {
  it('counts only worked time beyond the expected time on working days', () => {
    const r = computeOvertime(
      [day('2026-11-02', 480), day('2026-11-03', 560), day('2026-11-04', 400)],
      policy,
    );
    expect(r.days).toEqual([
      {
        date: '2026-11-03',
        expectedMinutes: 480,
        workedMinutes: 560,
        rawMinutes: 80,
        countedMinutes: 75,
      },
    ]);
    expect(r.rawMinutes).toBe(80);
    expect(r.countedMinutes).toBe(75);
  });

  it('needs the minimum before anything counts', () => {
    const r = computeOvertime([day('2026-11-02', 480 + 29), day('2026-11-03', 480 + 30)], policy);
    expect(r.countedMinutes).toBe(30);
    expect(r.rawMinutes).toBe(59);
  });

  it('counts nothing for a grade that is not eligible, but still shows the raw time', () => {
    const r = computeOvertime([day('2026-11-02', 600)], { ...policy, eligible: false });
    expect(r.countedMinutes).toBe(0);
    expect(r.rawMinutes).toBe(120);
  });

  it('leaves weekly-off and holiday work to the holiday-work claim', () => {
    const r = computeOvertime(
      [
        day('2026-11-01', 600, { dayType: 'weekly_off', expectedMinutes: 0 }),
        day('2026-11-05', 600, { dayType: 'holiday', expectedMinutes: 0 }),
        day('2026-11-06', 0, { expectedMinutes: 0 }),
      ],
      policy,
    );
    expect(r.countedMinutes).toBe(0);
    expect(r.days).toEqual([]);
  });

  it('rounds down, to the nearest, or up, per day', () => {
    expect(roundMinutes(50, 15, 'down')).toBe(45);
    expect(roundMinutes(50, 15, 'up')).toBe(60);
    expect(roundMinutes(52, 15, 'nearest')).toBe(45);
    expect(roundMinutes(53, 15, 'nearest')).toBe(60);
    expect(roundMinutes(45, 15, 'up')).toBe(45);
    expect(roundMinutes(50, 0, 'up')).toBe(50);
    expect(roundMinutes(50, 1, 'down')).toBe(50);
    const r = computeOvertime([day('2026-11-02', 530), day('2026-11-03', 530)], {
      ...policy,
      roundingMode: 'up',
    });
    expect(r.countedMinutes).toBe(120);
  });

  it('does not depend on the order of the days', () => {
    const a = computeOvertime([day('2026-11-03', 560), day('2026-11-02', 540)], policy);
    const b = computeOvertime([day('2026-11-02', 540), day('2026-11-03', 560)], policy);
    expect(a).toEqual(b);
  });

  it('finds the statutory window for a quarter and a year', () => {
    // A year that starts in April (an input, not a constant of this package).
    expect(limitWindow('2026-11-10', 'quarter', 4)).toEqual({
      from: '2026-10-01',
      to: '2026-12-31',
    });
    expect(limitWindow('2027-02-10', 'quarter', 4)).toEqual({
      from: '2027-01-01',
      to: '2027-03-31',
    });
    expect(limitWindow('2026-05-10', 'quarter', 4)).toEqual({
      from: '2026-04-01',
      to: '2026-06-30',
    });
    expect(limitWindow('2027-03-31', 'year', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(limitWindow('2026-04-01', 'year', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(limitWindow('2026-12-31', 'year', 1)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    // A year that starts in July: quarters follow it.
    expect(limitWindow('2026-08-15', 'quarter', 7)).toEqual({
      from: '2026-07-01',
      to: '2026-09-30',
    });
    expect(limitWindow('2026-02-15', 'quarter', 7)).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
    });
  });

  it('flags going over the limit and never flags without one', () => {
    const base = { window: 'quarter' as const, windowFrom: '2026-10-01', windowTo: '2026-12-31' };
    expect(flagOvertimeLimit({ ...base, limitMinutes: 3600, usedMinutes: 3600 }).over).toBe(false);
    expect(flagOvertimeLimit({ ...base, limitMinutes: 3600, usedMinutes: 3601 }).over).toBe(true);
    expect(
      flagOvertimeLimit({
        limitMinutes: null,
        window: null,
        windowFrom: null,
        windowTo: null,
        usedMinutes: 99999,
      }).over,
    ).toBe(false);
    expect(
      flagOvertimeLimit({ ...base, window: 'not_seeded', limitMinutes: 10, usedMinutes: 999 }).over,
    ).toBe(false);
  });
});

const starts: Record<string, string> = {
  '2026-10-26': '2026-10-26',
  '2026-11-26': '2026-11-26',
};
const periodStartOf = (date: string): string | null =>
  date >= '2026-11-26'
    ? '2026-11-26'
    : date >= '2026-10-26'
      ? '2026-10-26'
      : date >= '2026-09-26'
        ? '2026-09-26'
        : date >= '2026-08-26'
          ? '2026-08-26'
          : null;
void starts;

const base = (over: Partial<PayableInput> = {}): PayableInput => ({
  period: { from: '2026-10-26', to: '2026-11-25' },
  employment: { from: '2020-01-01', to: null },
  workingDays: [],
  lop: { entries: [], reversals: [] },
  lateLop: [],
  periodStartOf,
  ...over,
});

describe('payable days', () => {
  it('is the whole period for a person employed throughout', () => {
    const r = computePayableDays(base());
    expect(r).toMatchObject({
      daysInPeriodMilli: 31_000,
      daysEmployedMilli: 31_000,
      lopMilli: 0,
      paidDaysMilli: 31_000,
      joinedInPeriod: false,
      leftInPeriod: false,
    });
  });

  it('counts days employed for a joiner and for a leaver, ends included', () => {
    const joiner = computePayableDays(base({ employment: { from: '2026-11-11', to: null } }));
    expect(joiner.daysEmployedMilli).toBe(15_000); // 11..25 Nov
    expect(joiner).toMatchObject({
      joinedInPeriod: true,
      employedFrom: '2026-11-11',
      employedTo: '2026-11-25',
    });
    const leaver = computePayableDays(
      base({ employment: { from: '2020-01-01', to: '2026-11-10' } }),
    );
    expect(leaver.daysEmployedMilli).toBe(16_000); // 26 Oct..10 Nov
    expect(leaver).toMatchObject({ leftInPeriod: true, employedTo: '2026-11-10' });
    const both = computePayableDays(base({ employment: { from: '2026-11-01', to: '2026-11-01' } }));
    expect(both.daysEmployedMilli).toBe(1_000);
    expect(both.paidDaysMilli).toBe(1_000);
  });

  it('is zero for someone not employed in the period', () => {
    const r = computePayableDays(base({ employment: { from: '2026-12-01', to: null } }));
    expect(r.daysEmployedMilli).toBe(0);
    expect(r.paidDaysMilli).toBe(0);
    expect(r.joinedInPeriod).toBe(false);
  });

  it('subtracts loss of pay, half days included, from paid days', () => {
    const r = computePayableDays(
      base({
        lop: {
          entries: [
            { id: 'a', workDate: '2026-11-02', milliDays: 1000 },
            { id: 'b', workDate: '2026-11-03', milliDays: 500 },
          ],
          reversals: [],
        },
      }),
    );
    expect(r.lopMilli).toBe(1500);
    expect(r.paidDaysMilli).toBe(29_500);
  });

  it('takes back a correction made inside the period from the same period', () => {
    const r = computePayableDays(
      base({
        lop: {
          entries: [{ id: 'a', workDate: '2026-11-02', milliDays: 1000 }],
          reversals: [
            { id: 'r', originalWorkDate: '2026-11-02', effectiveOn: '2026-11-20', milliDays: 1000 },
          ],
        },
      }),
    );
    expect(r.lopMilli).toBe(0);
    expect(r.reversals).toEqual([]);
  });

  it('nets a correction made after the last day but before the close into the same period', () => {
    const r = computePayableDays(
      base({
        lop: {
          entries: [{ id: 'a', workDate: '2026-11-02', milliDays: 1000 }],
          // Dated 28 Nov: after the period ended (25 Nov), before it closes.
          reversals: [
            { id: 'r', originalWorkDate: '2026-11-02', effectiveOn: '2026-11-28', milliDays: 1000 },
          ],
        },
      }),
    );
    expect(r.lopMilli).toBe(0);
    expect(r.paidDaysMilli).toBe(31_000);
    expect(r.nettedReversalIds).toEqual(['r']);
    expect(r.reversals).toEqual([]);
  });

  it('nets a correction dated before the period began when the day is in the period', () => {
    const r = computePayableDays(
      base({
        lop: {
          entries: [{ id: 'a', workDate: '2026-11-10', milliDays: 1000 }],
          // Unpaid leave for 10 Nov approved in advance and cancelled on 20 Oct.
          reversals: [
            { id: 'r', originalWorkDate: '2026-11-10', effectiveOn: '2026-10-20', milliDays: 1000 },
          ],
        },
      }),
    );
    expect(r.lopMilli).toBe(0);
    expect(r.nettedReversalIds).toEqual(['r']);
    expect(r.reversals).toEqual([]);
    // From the period before it, the same correction (dated inside that period) is not an earlier reversal:
    // the original day lies after it.
    const before = computePayableDays(
      base({
        period: { from: '2026-09-26', to: '2026-10-25' },
        lop: {
          entries: [],
          reversals: [
            { id: 'r', originalWorkDate: '2026-11-10', effectiveOn: '2026-10-20', milliDays: 1000 },
          ],
        },
      }),
    );
    expect(before.reversals).toEqual([]);
    expect(before.nettedReversalIds).toEqual([]);
  });

  it('counts a correction of an earlier period only in the period it was made in, and only once', () => {
    const reversal = {
      id: 'r',
      originalWorkDate: '2026-10-05',
      effectiveOn: '2026-11-20',
      milliDays: 500,
    };
    // Made in this period: listed as an earlier reversal.
    expect(
      computePayableDays(base({ lop: { entries: [], reversals: [reversal] } })).reversals,
    ).toHaveLength(1);
    // Made after this period: it belongs to the next one.
    expect(
      computePayableDays(
        base({ lop: { entries: [], reversals: [{ ...reversal, effectiveOn: '2026-11-28' }] } }),
      ).reversals,
    ).toEqual([]);
    // The earlier period's snapshot netted it already: not listed again, nor netted twice.
    const carried = new Set(['r']);
    const again = computePayableDays(
      base({ lop: { entries: [], reversals: [reversal] }, carriedElsewhere: carried }),
    );
    expect(again.reversals).toEqual([]);
    expect(again.nettedReversalIds).toEqual([]);
    const same = computePayableDays(
      base({
        lop: {
          entries: [{ id: 'a', workDate: '2026-11-02', milliDays: 1000 }],
          reversals: [
            { id: 'r', originalWorkDate: '2026-11-02', effectiveOn: '2026-11-20', milliDays: 1000 },
          ],
        },
        carriedElsewhere: carried,
      }),
    );
    expect(same.lopMilli).toBe(1000);
  });

  it('keeps a correction for an earlier period as its own dated entry, not as negative loss of pay', () => {
    const r = computePayableDays(
      base({
        lop: {
          entries: [{ id: 'a', workDate: '2026-11-02', milliDays: 1000 }],
          reversals: [
            { id: 'r', originalWorkDate: '2026-10-05', effectiveOn: '2026-11-20', milliDays: 500 },
          ],
        },
      }),
    );
    expect(r.lopMilli).toBe(1000);
    expect(r.reversals).toEqual([
      {
        periodFrom: '2026-09-26',
        milliDays: 500,
        reversalId: 'r',
        originalWorkDate: '2026-10-05',
        effectiveOn: '2026-11-20',
      },
    ]);
  });

  it('reports late loss of pay against the period its day belongs to', () => {
    const r = computePayableDays(
      base({
        lateLop: [
          { id: 'l2', workDate: '2026-09-30', milliDays: 1000 },
          { id: 'l1', workDate: '2026-08-30', milliDays: 500 },
        ],
      }),
    );
    expect(r.lateLop).toEqual([
      { periodFrom: '2026-08-26', milliDays: 500, adjustmentId: 'l1' },
      { periodFrom: '2026-09-26', milliDays: 1000, adjustmentId: 'l2' },
    ]);
    expect(r.lopMilli).toBe(0);
  });

  it('flags a day that cannot be placed and never goes below zero or above the days employed', () => {
    const r = computePayableDays(
      base({
        employment: { from: '2026-11-24', to: null },
        lop: {
          entries: [
            { id: 'a', workDate: '2026-11-02', milliDays: 1000 },
            { id: 'b', workDate: '2026-11-24', milliDays: 1000 },
            { id: 'c', workDate: '2026-11-25', milliDays: 1000 },
            { id: 'd', workDate: '2026-11-25', milliDays: 500 },
          ],
          reversals: [],
        },
        lateLop: [{ id: 'x', workDate: '2020-01-01', milliDays: 500 }],
        periodStartOf: (d) => (d >= '2026-09-26' ? '2026-09-26' : null),
      }),
    );
    expect(r.issues).toEqual(
      expect.arrayContaining([
        'lop_outside_employment',
        'lop_exceeds_employed_days',
        'late_lop_period_unknown',
      ]),
    );
    expect(r.lopMilli).toBe(2000);
    expect(r.paidDaysMilli).toBe(0);
  });

  it('counts working days in the period and during employment', () => {
    const days = ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'].map((date, i) => ({
      date,
      working: i !== 1,
    }));
    const r = computePayableDays(
      base({
        period: { from: '2026-11-09', to: '2026-11-12' },
        employment: { from: '2026-11-11', to: null },
        workingDays: days,
      }),
    );
    expect(r.workingDaysInPeriodMilli).toBe(3000);
    expect(r.workingDaysEmployedMilli).toBe(2000);
  });

  it('maps to the payroll engine TimeInput as exact decimals', () => {
    const figures = computePayableDays(
      base({
        lop: { entries: [{ id: 'a', workDate: '2026-11-02', milliDays: 1500 }], reversals: [] },
        lateLop: [
          { id: 'l1', workDate: '2026-09-08', milliDays: 500 },
          { id: 'l2', workDate: '2026-09-29', milliDays: 1000 },
        ],
        workingDays: [{ date: '2026-11-02', working: true }],
      }),
    );
    expect(toTimeInput(figures)).toEqual({
      lopDays: '1.5',
      workingDays: { inPeriod: '1', employed: '1' },
      lateLop: [
        { periodFrom: '2026-08-26', days: '0.5' },
        { periodFrom: '2026-09-26', days: '1' },
      ],
    });
  });

  it('survives a rule-version change mid-period: the figures carry no rule, so both halves add up', () => {
    // Two policy versions in one period do not change day counts; the versions are recorded beside them.
    const first = computePayableDays(base({ period: { from: '2026-10-26', to: '2026-11-10' } }));
    const second = computePayableDays(base({ period: { from: '2026-11-11', to: '2026-11-25' } }));
    expect(first.daysInPeriodMilli + second.daysInPeriodMilli).toBe(31_000);
  });
});
