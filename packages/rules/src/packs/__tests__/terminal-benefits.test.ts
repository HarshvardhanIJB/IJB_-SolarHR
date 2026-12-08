/**
 * WP-37: the `terminal_benefits` wage category (Code s.2(y)(j)/(k): gratuity, retirement benefits,
 * ex-gratia on termination) counts in no wage base and no remuneration total, under both regimes.
 * Adding the category moved nothing: every output of `wages_definition.bases` is identical with a
 * large amount in it, and identical to the outputs computed without the variable at all.
 */
import { describe, expect, it } from 'vitest';
import { TERMINAL_BENEFITS_CATEGORY, WAGE_CATEGORY_VARIABLES, statutoryBook } from '../index';
import { rs, runComponents, st } from './helpers';

const book = statutoryBook();
const MH = st('MH');
const base = {
  basic: rs(12000),
  da: rs(1000),
  retaining_allowance: 0n,
  hra: rs(18000),
  conveyance: rs(10000),
  overtime: rs(500),
  commission: 0n,
  statutory_bonus: 0n,
  employer_contributions: 0n,
  special_expenses: 0n,
  other_excluded: rs(700),
  other_allowances: rs(4000),
};

describe('terminal_benefits wage category', () => {
  it('is a declared category of the wage definition', () => {
    expect(WAGE_CATEGORY_VARIABLES).toContain(TERMINAL_BENEFITS_CATEGORY);
  });
  for (const date of ['2025-06-15', '2026-01-15', '2026-11-15']) {
    it(`adds nothing to any base or total (${date})`, () => {
      const without = runComponents(book, 'wages_definition', 'bases', date, MH, base);
      const zero = runComponents(book, 'wages_definition', 'bases', date, MH, {
        ...base,
        terminal_benefits: 0n,
      });
      const big = runComponents(book, 'wages_definition', 'bases', date, MH, {
        ...base,
        terminal_benefits: rs(2000000),
      });
      expect(zero).toEqual(without);
      expect(big).toEqual(without);
    });
  }
});
