import { describe, expect, it } from 'vitest';
import { anniversaryWithin, birthdayWithin, nextOccurrence } from './celebrations-logic';

describe('celebration dates', () => {
  it('finds the next birthday across the year end and returns no year', () => {
    expect(birthdayWithin('1990-01-02', '2026-12-30', 7)).toEqual({ month: 1, day: 2, inDays: 3 });
    expect(birthdayWithin('1990-12-30', '2026-12-30', 7)).toMatchObject({ inDays: 0 });
    expect(birthdayWithin('1990-12-29', '2026-12-30', 7)).toBeNull();
  });

  it('keeps 29 February on the 28th in other years', () => {
    expect(nextOccurrence(2, 29, '2027-02-01')).toBe('2027-02-28');
    expect(nextOccurrence(2, 29, '2028-02-01')).toBe('2028-02-29');
  });

  it('counts completed years and never shows a zeroth anniversary', () => {
    expect(anniversaryWithin('2023-12-10', '2026-12-08', 7)).toEqual({
      on: '2026-12-10',
      years: 3,
      inDays: 2,
    });
    expect(anniversaryWithin('2026-12-10', '2026-12-08', 7)).toBeNull();
  });
});
