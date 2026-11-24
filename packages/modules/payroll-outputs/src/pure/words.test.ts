import { describe, expect, it } from 'vitest';
import { amountInWords, numberInWords } from './words';
import { inr, parseRupees, plainRupees } from './money';

describe('amount in words', () => {
  it('zero', () => {
    expect(amountInWords(0n)).toBe('Rupees Zero Only');
  });
  it('paise only and rupees with paise', () => {
    expect(amountInWords(50n)).toBe('Rupees Zero and Fifty Paise Only');
    expect(amountInWords(101n)).toBe('Rupees One and One Paise Only');
    expect(amountInWords(123_456_789n)).toBe(
      'Rupees Twelve Lakh Thirty-Four Thousand Five Hundred Sixty-Seven and Eighty-Nine Paise Only',
    );
  });
  it('thousands, lakhs and crores the Indian way', () => {
    expect(amountInWords(100_000n)).toBe('Rupees One Thousand Only');
    expect(amountInWords(10_000_000n)).toBe('Rupees One Lakh Only');
    expect(amountInWords(1_000_000_000n)).toBe('Rupees One Crore Only');
    expect(amountInWords(1_234_567_800n)).toBe(
      'Rupees One Crore Twenty-Three Lakh Forty-Five Thousand Six Hundred Seventy-Eight Only',
    );
    expect(numberInWords(150_00_00_000n)).toBe('One Hundred Fifty Crore');
    expect(amountInWords(100n * 100_000_000_000n)).toContain('Crore');
  });
  it('hundreds and teens', () => {
    expect(numberInWords(115n)).toBe('One Hundred Fifteen');
    expect(numberInWords(2_00_000n)).toBe('Two Lakh');
    expect(numberInWords(99_99_999n)).toBe(
      'Ninety-Nine Lakh Ninety-Nine Thousand Nine Hundred Ninety-Nine',
    );
  });
  it('refuses a negative amount', () => {
    expect(() => amountInWords(-1n)).toThrow();
  });
});

describe('money text', () => {
  it('groups the Indian way and keeps paise', () => {
    expect(inr(123_456_789n)).toBe('12,34,567.89');
    expect(inr(5n)).toBe('0.05');
    expect(inr(-100_000n)).toBe('-1,000.00');
    expect(plainRupees(123_456_789n)).toBe('1234567.89');
  });
  it('reads rupees without floats', () => {
    expect(parseRupees('1234.5')).toBe(123_450n);
    expect(parseRupees('7')).toBe(700n);
    expect(() => parseRupees('1.234')).toThrow();
  });
});
