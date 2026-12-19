import { describe, expect, it } from 'vitest';
import { parseWhole, progressPercent, weightLeft, weightedProgress } from './progress';

describe('progress', () => {
  it('is whole percent from start to target, rounded down, clamped', () => {
    expect(progressPercent(0n, 100n, 0n)).toBe(0);
    expect(progressPercent(0n, 100n, 37n)).toBe(37);
    expect(progressPercent(0n, 3n, 1n)).toBe(33);
    expect(progressPercent(0n, 100n, 250n)).toBe(100);
    expect(progressPercent(10n, 110n, 5n)).toBe(0);
  });

  it('works for a goal that goes down', () => {
    expect(progressPercent(100n, 60n, 80n)).toBe(50);
    expect(progressPercent(100n, 60n, 120n)).toBe(0);
    expect(progressPercent(100n, 60n, 10n)).toBe(100);
  });

  it('has no span, no progress', () => {
    expect(progressPercent(5n, 5n, 9n)).toBe(0);
  });

  it('never uses a float for money', () => {
    expect(progressPercent(0n, 500_000_000_00n, 250_000_000_00n)).toBe(50);
  });

  it('weights', () => {
    expect(weightLeft([30, 30])).toBe(40);
    expect(weightLeft([70, 50])).toBe(0);
    expect(
      weightedProgress([
        { weight: 50, progressPct: 100 },
        { weight: 50, progressPct: 0 },
      ]),
    ).toBe(50);
    expect(weightedProgress([])).toBe(0);
  });

  it('parses whole numbers only', () => {
    expect(parseWhole(' 42 ')).toBe(42n);
    expect(parseWhole('-3')).toBe(-3n);
    expect(parseWhole('4.5')).toBeNull();
    expect(parseWhole('abc')).toBeNull();
  });
});
