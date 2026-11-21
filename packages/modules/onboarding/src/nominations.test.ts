import { describe, expect, it } from 'vitest';
import {
  FULL_SHARE,
  ageOn,
  isMinor,
  nominationProblems,
  shareTotal,
  shareText,
  splitEvenly,
} from './nominations';

const nominee = (shareBp: number, extra: Record<string, unknown> = {}) => ({
  fullName: 'Asha Demo',
  relation: 'spouse',
  shareBp,
  ...extra,
});

describe('nomination shares', () => {
  it('splits evenly to exactly 100 %', () => {
    for (const n of [1, 2, 3, 4, 6, 7, 9]) {
      const parts = splitEvenly(n);
      expect(parts).toHaveLength(n);
      expect(shareTotal(parts.map((shareBp) => ({ shareBp })))).toBe(FULL_SHARE);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
    }
    expect(splitEvenly(0)).toEqual([]);
    expect(splitEvenly(3)).toEqual([3334, 3333, 3333]);
  });

  it('accepts shares that total 100 %', () => {
    expect(nominationProblems([nominee(6000), nominee(4000)], '2026-12-01', 18)).toEqual([]);
    expect(
      nominationProblems(
        splitEvenly(3).map((s) => nominee(s)),
        '2026-12-01',
        18,
      ),
    ).toEqual([]);
  });

  it('refuses shares that do not total 100 %', () => {
    expect(nominationProblems([nominee(6000), nominee(3999)], '2026-12-01', 18)).toContain('total');
    expect(nominationProblems([nominee(10001)], '2026-12-01', 18)).toContain('share');
    expect(nominationProblems([nominee(10000), nominee(0)], '2026-12-01', 18)).toContain('share');
  });

  it('needs a nominee unless the nomination is optional', () => {
    expect(nominationProblems([], '2026-12-01', 18)).toEqual(['none']);
    expect(nominationProblems([], '2026-12-01', 18, { required: false })).toEqual([]);
  });

  it('needs a guardian for a minor, by the age limit of the setting', () => {
    const child = (guardianName?: string) =>
      nominee(10000, { relation: 'child', dateOfBirth: '2012-05-10', guardianName });
    expect(nominationProblems([child()], '2026-12-01', 18)).toContain('minor_without_guardian');
    expect(nominationProblems([child('Asha Demo')], '2026-12-01', 18)).toEqual([]);
    // The same child is not a minor under a lower limit: the limit is data.
    expect(nominationProblems([child()], '2026-12-01', 14)).toEqual([]);
  });

  it('counts completed years', () => {
    expect(ageOn('2008-12-02', '2026-12-01')).toBe(17);
    expect(ageOn('2008-12-01', '2026-12-01')).toBe(18);
    expect(isMinor('2008-12-02', '2026-12-01', 18)).toBe(true);
    expect(isMinor('2008-12-01', '2026-12-01', 18)).toBe(false);
  });

  it('writes a share as a percentage', () => {
    expect(shareText(3334)).toBe('33.34');
    expect(shareText(10000)).toBe('100.00');
    expect(shareText(500)).toBe('5.00');
  });
});
