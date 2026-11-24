import { describe, expect, it } from 'vitest';
import { OTHER_KEY, changeFrom, costTotals, rollUp, suppressSmall } from './cost';

const rows = [
  ['1', 'dA', 100n, 10n],
  ['2', 'dA', 200n, 20n],
  ['3', 'dB', 300n, 30n],
  ['4', 'dC', 50n, 5n],
  ['1', 'dA', 100n, 10n], // same person, another run: not another head
].map(([personId, dimensionKey, gross, employerContributions]) => ({
  personId: personId as string,
  dimensionKey: dimensionKey as string,
  gross: gross as bigint,
  employerContributions: employerContributions as bigint,
  cost: (gross as bigint) + (employerContributions as bigint),
}));

describe('cost roll-ups', () => {
  const groups = rollUp(rows, (k) => `Dept ${k}`);
  it('sums by group and counts distinct people', () => {
    const a = groups.find((g) => g.key === 'dA')!;
    expect([a.headcount, a.gross, a.employerContributions, a.cost]).toEqual([2, 400n, 40n, 440n]);
    expect(groups[0]!.key).toBe('dA'); // largest first
  });
  it('merges small groups without changing totals', () => {
    const merged = suppressSmall(groups, 2, 'Other');
    expect(costTotals(merged)).toEqual(costTotals(groups));
    expect(merged.some((g) => g.headcount < 2)).toBe(false);
  });
  it('shows an other group when enough people sit in the small ones', () => {
    const many = rollUp(
      ['a', 'b', 'c', 'd', 'e', 'f']
        .map((p, i) => ({
          personId: p,
          dimensionKey: `d${i}`,
          gross: 1n,
          employerContributions: 0n,
          cost: 1n,
        }))
        .concat(
          ['g', 'h', 'i'].map((p) => ({
            personId: p,
            dimensionKey: 'big',
            gross: 1n,
            employerContributions: 0n,
            cost: 1n,
          })),
        ),
      (k) => k,
    );
    const merged = suppressSmall(many, 3, 'Other');
    expect(merged.map((g) => g.key).sort()).toEqual(['big', OTHER_KEY].sort());
    expect(merged.find((g) => g.key === OTHER_KEY)!.headcount).toBe(6);
  });
  it('change from the previous period', () => {
    const prev = rollUp(rows.slice(0, 3), (k) => k);
    const change = changeFrom(groups, prev);
    expect(change.get('dA')).toEqual({ change: 330n - 330n + (440n - 330n), percent: 33.3 });
    expect(change.get('dC')).toEqual({ change: null, percent: null });
    expect(changeFrom(groups, null).get('dA')).toEqual({ change: null, percent: null });
  });
});
