import { describe, expect, it } from 'vitest';
import { milliToText, textToMilli } from './days';

describe('days as thousandths', () => {
  it('round-trips exact decimals without floats', () => {
    for (const [milli, text] of [
      [0, '0'],
      [1000, '1'],
      [1500, '1.5'],
      [250, '0.25'],
      [31_000, '31'],
      [12_500, '12.5'],
      [1, '0.001'],
    ] as const) {
      expect(milliToText(milli)).toBe(text);
      expect(textToMilli(text)).toBe(milli);
    }
  });
  it('refuses what is not a day count', () => {
    expect(() => textToMilli('-1')).toThrow();
    expect(() => textToMilli('1.5x')).toThrow();
    expect(() => milliToText(1.5)).toThrow();
    expect(() => textToMilli('0.0005')).toThrow();
  });
});
