import { describe, expect, it } from 'vitest';
import {
  addMonths,
  atStoryTime,
  monthsBetween,
  periodOfMonth,
  realClockIsOn,
  resetStoryTime,
} from './clock';

describe('story clock', () => {
  it('works out months and the attendance period a pay month reads', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -3)).toBe('2026-10');
    expect(monthsBetween('2026-09', '2026-12')).toEqual([
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    expect(periodOfMonth('2026-12', 26)).toEqual({ from: '2026-11-26', to: '2026-12-25' });
    expect(periodOfMonth('2027-03', 1)).toEqual({ from: '2027-03-01', to: '2027-03-31' });
  });

  it('shifts the process clock only inside a step, also when the step throws', async () => {
    const past = new Date('2026-01-15T10:00:00+05:30');
    const seen = await atStoryTime(past, async () => ({ now: Date.now(), made: new Date() }));
    expect(Math.abs(seen.now - past.getTime())).toBeLessThan(5_000);
    expect(seen.made instanceof Date).toBe(true);
    expect(realClockIsOn()).toBe(true);
    expect(Math.abs(Date.now() - new Date().getTime())).toBeLessThan(5_000);
    await expect(
      atStoryTime(past, async () => {
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    expect(realClockIsOn()).toBe(true);
    expect(Math.abs(Date.now() - past.getTime())).toBeGreaterThan(60_000);
    resetStoryTime();
  });
});
