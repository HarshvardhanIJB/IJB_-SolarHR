import { describe, expect, it } from 'vitest';
import { computeOvertime } from './overtime';

const policy = {
  eligible: true,
  minMinutes: 60,
  roundingMinutes: 15,
  roundingMode: 'down' as const,
};
const day = (over: number, approvedMinutes?: number) =>
  computeOvertime(
    [
      {
        date: '2026-10-20',
        dayType: 'working',
        expectedMinutes: 480,
        workedMinutes: 480 + over,
        approvedMinutes,
      },
    ],
    policy,
  ).countedMinutes;

describe('the overtime minimum and an approval', () => {
  it('tests the minimum against the time worked over, then stops at what was approved', () => {
    expect(day(75, 30)).toBe(30);
    expect(day(40, 30)).toBe(0);
    expect(day(75, 120)).toBe(75);
  });

  it('is unchanged where no approval is involved', () => {
    expect(day(75)).toBe(75);
    expect(day(40)).toBe(0);
  });
});
