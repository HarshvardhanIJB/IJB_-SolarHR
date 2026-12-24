import { describe, expect, it } from 'vitest';
import { countedPaise, crossesCashLimit, fyStartOf, partyKey, voucherLabel } from './cash';

describe('petty cash arithmetic', () => {
  it('adds a count up in paise', () => {
    expect(countedPaise({ '50000': 3, '10000': 2, '500': 1, '1': 50 })).toBe(170_550n);
    expect(countedPaise({})).toBe(0n);
  });

  it('starts the financial year in April', () => {
    expect(fyStartOf('2026-03-31')).toBe(2025);
    expect(fyStartOf('2026-04-01')).toBe(2026);
  });

  it('labels a voucher by float, year and number', () => {
    expect(voucherLabel('PUN1', 2026, 7)).toBe('PUN1/26-27/0007');
    expect(voucherLabel('PUN1', 2099, 12_345)).toBe('PUN1/99-00/12345');
  });

  it('treats spellings of one payee as one', () => {
    expect(partyKey('Shree  Traders.')).toBe(partyKey('shree traders'));
    expect(partyKey('Shree Traders')).not.toBe(partyKey('Shri Traders'));
  });

  it('warns only above the cash limit', () => {
    const limitPaise = 1_000_000n;
    expect(
      crossesCashLimit({ alreadyPaidPaise: 600_000n, amountPaise: 400_000n, limitPaise }),
    ).toBe(false);
    expect(
      crossesCashLimit({ alreadyPaidPaise: 600_000n, amountPaise: 400_001n, limitPaise }),
    ).toBe(true);
    expect(crossesCashLimit({ alreadyPaidPaise: 0n, amountPaise: 9n, limitPaise: null })).toBe(
      false,
    );
  });
});
