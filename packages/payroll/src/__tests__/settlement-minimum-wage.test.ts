/** WP-37 review: the bonus ceiling's minimum wage comes from the pack, never a silent zero. */
import { describe, expect, it } from 'vitest';
import { computeBonus, minimumWageMonthly } from '../index';
import { settlementBook } from './fixtures/frozen-settlement';

const book = settlementBook();

describe('minimum wage for the bonus ceiling', () => {
  it('reads the zone and skill rate of the state (invented XA: skilled ₹12,000)', () => {
    const mw = minimumWageMonthly(book, {
      country: 'IN',
      date: '2026-08-01',
      state: 'XA',
      zone: 'z1',
      skill: 'skilled',
    });
    expect(mw).toMatchObject({ kind: 'applies', amount: 1200000n });
  });
  it('is not applicable when no zone is recorded, and missing when no order resolves', () => {
    expect(
      minimumWageMonthly(book, {
        country: 'IN',
        date: '2026-08-01',
        state: 'XA',
        zone: null,
        skill: null,
      }),
    ).toEqual({
      kind: 'not_applicable',
    });
    expect(
      minimumWageMonthly(book, {
        country: 'IN',
        date: '2026-08-01',
        state: 'MH',
        zone: 'z1',
        skill: 'skilled',
      }).kind,
    ).toBe('missing');
    expect(
      minimumWageMonthly(book, {
        country: 'IN',
        date: '2026-08-01',
        state: 'XA',
        zone: 'z9',
        skill: 'skilled',
      }).kind,
    ).toBe('missing');
  });
  it('lifts the monthly bonus wage to the minimum wage when that is higher than ₹7,000', () => {
    // ₹15,000 bonus wage, minimum wage ₹12,000 > ₹7,000: counted 12,000 a month; 12 × 12,000 = 1,44,000
    // × 12 % = ₹17,280.
    const mw = minimumWageMonthly(book, {
      country: 'IN',
      date: '2025-04-01',
      state: 'XA',
      zone: 'z1',
      skill: 'skilled',
    });
    const amount = mw.kind === 'applies' ? mw.amount : 0n;
    const months = Array.from({ length: 12 }, (_, i) => {
      const idx = 2025 * 12 + 3 + i;
      const y = (idx - (idx % 12)) / 12;
      return {
        periodFrom: `${y}-${String((idx % 12) + 1).padStart(2, '0')}-01`,
        bonusWage: 1500000n,
        daysWorked: '30',
        minimumWageMonthly: amount,
      };
    });
    const b = computeBonus(book, {
      scope: { country: 'IN' },
      date: '2026-03-31',
      months,
      ratePercent: '12',
      exGratia: null,
    });
    expect(b.bonus).toBe(1728000n);
  });
});
