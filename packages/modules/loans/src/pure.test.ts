import { describe, expect, it } from 'vitest';
import {
  addMonths,
  buildSchedule,
  describeInstalments,
  inr,
  instalmentCode,
  isFirstOfMonth,
  monthStart,
  parseLoanLine,
  parseRupees,
  endDates,
} from './pure';

describe('addMonths', () => {
  it('moves by whole months and always returns the first of the month', () => {
    expect(addMonths('2026-08-01', 0)).toBe('2026-08-01');
    expect(addMonths('2026-08-01', 1)).toBe('2026-09-01');
    expect(addMonths('2026-12-01', 1)).toBe('2027-01-01');
    expect(addMonths('2026-11-01', 14)).toBe('2028-01-01');
    expect(addMonths('2026-01-01', -1)).toBe('2025-12-01');
    expect(addMonths('2026-03-01', -15)).toBe('2024-12-01');
  });
});

describe('dates', () => {
  it('knows a first of month', () => {
    expect(isFirstOfMonth('2026-08-01')).toBe(true);
    expect(isFirstOfMonth('2026-08-02')).toBe(false);
    expect(isFirstOfMonth('2026-13-01')).toBe(false);
    expect(isFirstOfMonth('2026-00-01')).toBe(false);
    expect(isFirstOfMonth('2026-8-01')).toBe(false);
    expect(isFirstOfMonth('')).toBe(false);
  });

  it('takes the month a date falls in', () => {
    expect(monthStart('2026-08-31')).toBe('2026-08-01');
    expect(monthStart('2026-12-01')).toBe('2026-12-01');
  });
});

describe('buildSchedule', () => {
  it('adds up to the principal exactly, for many principals and counts', () => {
    const principals = [
      1n,
      7n,
      99n,
      100n,
      101n,
      999_999n,
      1_000_001n,
      2_500_000n,
      6_000_000n,
      12_345_678_901n,
      9_999_999_999_999n,
    ];
    for (const principal of principals) {
      for (const count of [1, 2, 3, 4, 5, 6, 7, 11, 12, 24, 36, 60, 120]) {
        if (principal < BigInt(count)) continue;
        const lines = buildSchedule(principal, count, '2026-08-01');
        expect(lines).toHaveLength(count);
        expect(lines.reduce((sum, l) => sum + l.amountPaise, 0n)).toBe(principal);
        expect(lines.every((l) => l.amountPaise > 0n)).toBe(true);
        expect(lines.map((l) => l.no)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
      }
    }
  });

  it('makes equal instalments and lets the last one take the remainder', () => {
    // ₹10,000.01 over three: 3,33,333 paise twice, then 3,33,335.
    const lines = buildSchedule(1_000_001n, 3, '2026-08-01');
    expect(lines.map((l) => l.amountPaise)).toEqual([333_333n, 333_333n, 333_335n]);
    const even = buildSchedule(6_000_000n, 3, '2026-08-01');
    expect(even.map((l) => l.amountPaise)).toEqual([2_000_000n, 2_000_000n, 2_000_000n]);
    // The remainder is always smaller than the count, so the last is never far from the others.
    for (const count of [2, 5, 7, 12, 13]) {
      const spread = buildSchedule(1_000_003n, count, '2026-08-01');
      const first = spread[0]!.amountPaise;
      const last = spread[count - 1]!.amountPaise;
      expect(last - first).toBeGreaterThanOrEqual(0n);
      expect(last - first).toBeLessThan(BigInt(count));
      expect(spread.slice(0, -1).every((l) => l.amountPaise === first)).toBe(true);
    }
  });

  it('takes one instalment for one count', () => {
    expect(buildSchedule(123_457n, 1, '2026-02-01')).toEqual([
      { no: 1, dueMonth: '2026-02-01', amountPaise: 123_457n },
    ]);
  });

  it('moves one month at a time, across the year end', () => {
    const lines = buildSchedule(5_000_000n, 5, '2026-11-01');
    expect(lines.map((l) => l.dueMonth)).toEqual([
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
  });

  it('refuses what cannot be a schedule', () => {
    // Smaller than the count: an instalment would be nothing.
    expect(() => buildSchedule(2n, 3, '2026-08-01')).toThrow(RangeError);
    expect(() => buildSchedule(0n, 1, '2026-08-01')).toThrow(RangeError);
    expect(() => buildSchedule(-5n, 1, '2026-08-01')).toThrow(RangeError);
    expect(() => buildSchedule(100n, 0, '2026-08-01')).toThrow(RangeError);
    expect(() => buildSchedule(100n, 1.5, '2026-08-01')).toThrow(RangeError);
    expect(() => buildSchedule(100n, 2, '2026-08-15')).toThrow(RangeError);
  });
});

describe('payroll line codes', () => {
  it('round-trips an instalment id through its code and the lines the engine makes of it', () => {
    const id = '0f1e2d3c-4b5a-4968-8776-65544332211a';
    const code = instalmentCode(id);
    expect(code).toBe('i0f1e2d3c4b5a4968877665544332211a');
    expect(code).toMatch(/^i[0-9a-f]{32}$/);
    expect(parseLoanLine(`recovery.src.loans.${code}`)).toEqual({
      part: 'instalment',
      instalmentId: id,
    });
    expect(parseLoanLine(`carried.src.loans.${code}`)).toEqual({
      part: 'carried',
      instalmentId: id,
    });
  });

  it('ignores every other line', () => {
    const code = instalmentCode('0f1e2d3c-4b5a-4968-8776-65544332211a');
    expect(parseLoanLine('tds')).toBeNull();
    expect(parseLoanLine(`recovery.src.expenses.${code}`)).toBeNull();
    expect(parseLoanLine(`src.loans.${code}`)).toBeNull();
    expect(parseLoanLine(`recovery.src.loans.${code}x`)).toBeNull();
    expect(parseLoanLine('recovery.src.loans.i1234')).toBeNull();
    expect(parseLoanLine(`earning.src.loans.${code}`)).toBeNull();
  });
});

describe('money words', () => {
  it('writes rupees with Indian grouping and paise only when there are some', () => {
    expect(inr(0n)).toBe('₹0');
    expect(inr(100n)).toBe('₹1');
    expect(inr(1_000_001n)).toBe('₹10,000.01');
    expect(inr(12_345_678_00n)).toBe('₹1,23,45,678');
    expect(inr(5n)).toBe('₹0.05');
    expect(inr(-250_050n)).toBe('-₹2,500.50');
  });

  it('reads what a person types as paise, or says it is not money', () => {
    expect(parseRupees('12,500')).toBe(1_250_000n);
    expect(parseRupees('₹ 12,500.5')).toBe(1_250_050n);
    expect(parseRupees('12500.50')).toBe(1_250_050n);
    expect(parseRupees('0.01')).toBe(1n);
    expect(parseRupees('1')).toBe(100n);
    expect(parseRupees('0')).toBeNull();
    expect(parseRupees('')).toBeNull();
    expect(parseRupees('abc')).toBeNull();
    expect(parseRupees('1.234')).toBeNull();
    expect(parseRupees('-5')).toBeNull();
    expect(parseRupees('1e5')).toBeNull();
  });

  it('counts instalments by status', () => {
    expect(
      describeInstalments([
        { status: 'recovered' },
        { status: 'recovered' },
        { status: 'short' },
        { status: 'scheduled' },
        { status: 'cancelled' },
      ]),
    ).toEqual({ recovered: 2, short: 1, scheduled: 1, cancelled: 1 });
  });
});

describe('when a loan should end', () => {
  const due = ['2026-08-01', '2026-09-01', '2026-10-01'];
  const taken = (onDate: string, amountPaise: bigint) => ({ onDate, amountPaise });

  it('is the last scheduled month while nothing is carried', () => {
    expect(endDates({ dueMonths: due, carriedPaise: 0n, owedPaise: 100n, recoveries: [] })).toEqual(
      { planned: '2026-10-01', expected: '2026-10-01' },
    );
  });

  it('moves later when a shortfall is carried, at the pace payroll is taking it', () => {
    expect(
      endDates({
        dueMonths: due,
        carriedPaise: 10_000n,
        owedPaise: 60_000n,
        recoveries: [taken('2026-08-31', 20_000n)],
      }),
    ).toEqual({ planned: '2026-10-01', expected: '2026-11-01' });
    // Never the planned month itself once something is carried.
    expect(
      endDates({
        dueMonths: due,
        carriedPaise: 1n,
        owedPaise: 1n,
        recoveries: [taken('2026-08-31', 20_000n)],
      }).expected,
    ).toBe('2026-11-01');
  });

  it('says it cannot tell when nothing was taken', () => {
    expect(endDates({ dueMonths: due, carriedPaise: 5n, owedPaise: 5n, recoveries: [] })).toEqual({
      planned: '2026-10-01',
      expected: null,
    });
  });
});
