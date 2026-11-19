import { describe, expect, it } from 'vitest';
import { addDays, addMonths, isBetween, monthGrid, startOfWeek } from './dates';
import { formatMoney, initials, parseMoney, tintFor } from './format';
import { formatHotkey, matchesHotkey } from './use-hotkey';
import { springs, staggerDelay, STAGGER_CAP, timings } from '../motion/presets';

describe('money formatting (integer paise, Indian grouping)', () => {
  it('formats lakh/crore grouping without floats', () => {
    expect(formatMoney(1_234_567_50n)).toBe('₹12,34,567.50');
    expect(formatMoney(2_600_000_00n)).toBe('₹26,00,000');
    expect(formatMoney(5n)).toBe('₹0.05');
    expect(formatMoney(-1_500_00n)).toBe('−₹1,500');
  });
  it('compact form for tiles truncates to one decimal', () => {
    expect(formatMoney(46_82_350_00n, { compact: true })).toBe('₹46.8 L');
    expect(formatMoney(3_12_00_000_00n, { compact: true })).toBe('₹3.1 Cr');
    expect(formatMoney(84_500_00n, { compact: true })).toBe('₹84,500');
  });
  it('handles values beyond Number precision', () => {
    expect(formatMoney(9_007_199_254_740_993_00n, { symbol: false })).toBe(
      '9,00,71,99,25,47,40,993',
    );
  });
  it('parses user input to paise', () => {
    expect(parseMoney('12,34,567.5')).toBe(1_234_567_50n);
    expect(parseMoney('₹ 1,500')).toBe(1_500_00n);
    expect(parseMoney('0.05')).toBe(5n);
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('1.234')).toBeNull();
  });
});

describe('identity helpers', () => {
  it('initials', () => {
    expect(initials('Aarav Mehta')).toBe('AM');
    expect(initials('Kavya')).toBe('K');
    expect(initials('  Priya   Subramanian ')).toBe('PS');
  });
  it('tint is stable and in range', () => {
    expect(tintFor('Ishita Rao')).toBe(tintFor('Ishita Rao'));
    for (const n of ['a', 'bb', 'Zoya Ahmed', 'Omkar Jain'])
      expect(tintFor(n)).toBeGreaterThanOrEqual(1);
  });
});

describe('dates', () => {
  it('adds days and months across boundaries', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
  });
  it('builds a Monday-first 6×7 month grid', () => {
    const g = monthGrid('2026-11-19');
    expect(g).toHaveLength(42);
    expect(g[0]).toBe('2026-10-26');
    expect(startOfWeek('2026-11-19')).toBe('2026-11-16');
  });
  it('isBetween is order-independent', () => {
    expect(isBetween('2026-11-20', '2026-11-25', '2026-11-18')).toBe(true);
  });
});

describe('hotkeys', () => {
  const ev = (key: string, mods: Partial<KeyboardEvent> = {}) =>
    ({
      key,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
    }) as KeyboardEvent;
  it('matches simple and modified keys', () => {
    expect(matchesHotkey('a', ev('a'))).toBe(true);
    expect(matchesHotkey('a', ev('a', { ctrlKey: true }))).toBe(false);
    expect(matchesHotkey('shift+?', ev('?', { shiftKey: true }))).toBe(true);
    expect(matchesHotkey('esc', ev('Escape'))).toBe(true);
  });
  it('formats for display', () => {
    expect(formatHotkey('mod+k', true)).toEqual(['⌘', 'K']);
    expect(formatHotkey('mod+k', false)).toEqual(['Ctrl', 'K']);
  });
});

describe('motion presets', () => {
  it('match the design spec', () => {
    expect(springs.snappy).toMatchObject({ stiffness: 500, damping: 38 });
    expect(springs.smooth).toMatchObject({ stiffness: 300, damping: 32 });
    expect(springs.gentle).toMatchObject({ stiffness: 170, damping: 26 });
    expect(timings.reducedFade.duration).toBe(0.15);
    expect(timings.count.duration).toBe(0.4);
  });
  it('stagger is 20 ms apart, capped at 10 rows', () => {
    expect(staggerDelay(1)).toBeCloseTo(0.02);
    expect(staggerDelay(50)).toBeCloseTo(STAGGER_CAP * 0.02);
  });
  it('no fixed timing exceeds the 500 ms budget', () => {
    for (const t of Object.values(timings)) expect(t.duration).toBeLessThanOrEqual(0.5);
  });
});
