import { rational } from '@solarhr/rules';
import { describe, expect, it } from 'vitest';
import {
  completedMonths,
  computeRecovery,
  recoveryProblem,
  type RecoveryPolicy,
  recoveryFacts,
} from './recovery';

const laptop: RecoveryPolicy = {
  basis: 'depreciated_value',
  method: 'straight_line',
  usefulLifeMonths: 36n,
  yearlyRate: rational(0n),
  salvageShare: rational(1n, 10n),
  damagedShare: rational(1n, 2n),
  notReturnedShare: rational(1n),
  roundingStepPaise: 100n,
  roundingMode: 'nearest',
};
const cost = 6_000_000n; // ₹60,000

describe('completed months', () => {
  it('counts a month only once its day is reached', () => {
    expect(completedMonths('2025-12-08', '2026-12-08')).toBe(12);
    expect(completedMonths('2025-12-09', '2026-12-08')).toBe(11);
    expect(completedMonths('2026-01-31', '2026-02-28')).toBe(1);
    expect(completedMonths('2026-02-28', '2026-02-01')).toBe(0);
  });
});

describe('recovery', () => {
  const at = { purchasedOn: '2025-12-08', asOf: '2026-12-08', purchaseValuePaise: cost };

  it('straight line: ₹60,000, one of three years, half recovered when damaged = ₹21,000', () => {
    const r = computeRecovery(laptop, { ...at, outcome: 'returned_damaged' });
    expect(r.ageMonths).toBe(12);
    expect(r.bookValuePaise).toBe(4_200_000n);
    expect(r.amountPaise).toBe(2_100_000n);
  });

  it('nothing is recovered for a thing returned in order', () => {
    expect(computeRecovery(laptop, { ...at, outcome: 'returned' }).amountPaise).toBe(0n);
  });

  it('never falls below the salvage value', () => {
    const r = computeRecovery(laptop, {
      ...at,
      purchasedOn: '2015-01-01',
      outcome: 'not_returned',
    });
    expect(r.amountPaise).toBe(600_000n);
  });

  it('declining balance: ₹20,000 at 40 % a year after 14 months = ₹11,200', () => {
    const phone: RecoveryPolicy = {
      ...laptop,
      method: 'declining_balance',
      yearlyRate: rational(2n, 5n),
      salvageShare: rational(1n, 20n),
    };
    const r = computeRecovery(phone, {
      purchaseValuePaise: 2_000_000n,
      purchasedOn: '2025-10-08',
      asOf: '2026-12-08',
      outcome: 'not_returned',
    });
    expect(r.ageMonths).toBe(14);
    expect(r.amountPaise).toBe(1_120_000n);
  });

  it('purchase value basis ignores age; no basis recovers nothing', () => {
    const shoes = { ...laptop, basis: 'purchase_value' as const };
    expect(computeRecovery(shoes, { ...at, outcome: 'not_returned' }).amountPaise).toBe(cost);
    const sim = { ...laptop, basis: 'none' as const };
    expect(computeRecovery(sim, { ...at, outcome: 'not_returned' }).amountPaise).toBe(0n);
  });

  it('rounds by the step and mode it is given', () => {
    const r = computeRecovery(
      { ...laptop, roundingStepPaise: 100n, roundingMode: 'down' },
      { ...at, purchaseValuePaise: 100_001n, outcome: 'returned_damaged' },
    );
    expect(r.amountPaise % 100n).toBe(0n);
    expect(r.amountPaise).toBeLessThanOrEqual(35_000n);
  });
});

describe('a figure typed in place of the policy figure', () => {
  const base = { computedPaise: 2_100_000n, valuePaise: 6_000_000n, mayExceed: false };

  it('stands with a reason up to the value of the thing, and needs one', () => {
    expect(recoveryProblem({ ...base, finalPaise: 2_100_000n, reason: '' })).toBeNull();
    expect(recoveryProblem({ ...base, finalPaise: 0n, reason: '' })).toBe('reasonRequired');
    expect(
      recoveryProblem({ ...base, finalPaise: 6_000_000n, reason: 'Not repairable' }),
    ).toBeNull();
  });

  it('may exceed the value only for someone who holds the higher right', () => {
    const over = { ...base, finalPaise: 6_000_001n, reason: 'Includes the data recovery' };
    expect(recoveryProblem(over)).toBe('aboveValue');
    expect(recoveryProblem({ ...over, mayExceed: true })).toBeNull();
  });
});

describe('what the audit keeps of a recovery', () => {
  it('has both figures in paise and says whether the policy figure was overridden', () => {
    expect(recoveryFacts({ computedPaise: 4_200_000n, finalPaise: 4_200_000n })).toEqual({
      computedPaise: '4200000',
      recoveryPaise: '4200000',
      overridden: false,
    });
    expect(recoveryFacts({ computedPaise: 4_200_000n, finalPaise: 0n }).overridden).toBe(true);
  });
});
