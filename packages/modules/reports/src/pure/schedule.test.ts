import { describe, expect, it } from 'vitest';
import { dueSlots, nextRun } from './schedule';

const ZONE = 'Asia/Kolkata';
const after = (iso: string) => new Date(iso);
const next = (...args: Parameters<typeof nextRun>) => nextRun(...args).toISOString();

describe('the next run', () => {
  it('is at the time of day in the organisation’s zone', () => {
    const daily = { frequency: 'daily', at: '09:00' } as const;
    // 08:00 in India: today at 09:00, which is 03:30 UTC.
    expect(next(daily, ZONE, after('2026-12-15T02:30:00Z'))).toBe('2026-12-15T03:30:00.000Z');
    // Exactly 09:00: the one after.
    expect(next(daily, ZONE, after('2026-12-15T03:30:00Z'))).toBe('2026-12-16T03:30:00.000Z');
    // Just after midnight in India is still the evening before in UTC.
    expect(next({ frequency: 'daily', at: '00:15' }, ZONE, after('2026-12-14T18:35:00Z'))).toBe(
      '2026-12-14T18:45:00.000Z',
    );
  });

  it('falls on the weekday asked for', () => {
    // 15 December 2026 is a Tuesday; Monday is the 21st.
    expect(
      next({ frequency: 'weekly', weekDay: 1, at: '09:00' }, ZONE, after('2026-12-15T04:00:00Z')),
    ).toBe('2026-12-21T03:30:00.000Z');
  });

  it('runs on the last day of a shorter month', () => {
    const rule = { frequency: 'monthly', monthDay: 31, at: '18:00' } as const;
    expect(next(rule, ZONE, after('2027-02-01T00:00:00Z'))).toBe('2027-02-28T12:30:00.000Z');
    expect(next(rule, ZONE, after('2027-02-28T13:00:00Z'))).toBe('2027-03-31T12:30:00.000Z');
  });
});

describe('after a stop', () => {
  const weekly = { frequency: 'weekly', weekDay: 1, at: '09:00' } as const;

  it('gives every slot that has come due, the latest last', () => {
    const first = new Date('2026-12-07T03:30:00Z');
    const { slots, earlier } = dueSlots(weekly, ZONE, first, new Date('2026-12-22T00:00:00Z'));
    expect(earlier).toBe(0);
    expect(slots.map((d) => d.toISOString().slice(0, 10))).toEqual([
      '2026-12-07',
      '2026-12-14',
      '2026-12-21',
    ]);
    expect(dueSlots(weekly, ZONE, first, first)).toEqual({ slots: [first], earlier: 0 });
  });

  it('keeps only the latest few of a long one, and counts the rest', () => {
    const { slots, earlier } = dueSlots(
      { frequency: 'daily', at: '09:00' },
      ZONE,
      new Date('2026-01-01T03:30:00Z'),
      new Date('2026-12-01T04:00:00Z'),
    );
    expect(slots).toHaveLength(13);
    // 1 January to 1 December is 335 mornings.
    expect(earlier).toBe(335 - 13);
    expect(slots.at(-1)!.toISOString()).toBe('2026-12-01T03:30:00.000Z');
  });
});
