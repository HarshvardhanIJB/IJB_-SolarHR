import { describe, expect, it } from 'vitest';
import {
  availableMilli,
  checkBalance,
  countLeaveDays,
  creditRemainders,
  formatDays,
  parseDays,
  requestsOverlap,
  sumBalance,
  validatePortions,
  weekdayOf,
  type LedgerLine,
} from './index';

// Invented calendar: Sundays are weekly offs; 2026-11-11 (a Wednesday) is a holiday.
const sundays = (date: string) => weekdayOf(date) === 0;
const holiday = (date: string) => (date === '2026-11-11' ? 'Test holiday' : null);
const count = (over: Partial<Parameters<typeof countLeaveDays>[0]> = {}) =>
  countLeaveDays({
    from: '2026-11-09',
    to: '2026-11-13',
    startPortion: 'full',
    endPortion: 'full',
    isWeeklyOff: sundays,
    holidayOn: holiday,
    ...over,
  });

describe('counting leave days', () => {
  it('skips a holiday in the middle of a request', () => {
    const r = count();
    expect(r.totalMilli).toBe(4000);
    expect(r.days.find((d) => d.date === '2026-11-11')).toMatchObject({
      skipped: 'holiday',
      milliDays: 0,
      label: 'Test holiday',
    });
  });
  it('counts two and a half days around a holiday', () => {
    const r = count({ to: '2026-11-12', endPortion: 'first_half' });
    // Mon 9 full, Tue 10 full, Wed 11 holiday, Thu 12 half
    expect(r.totalMilli).toBe(2500);
    expect(r.spanDays).toBe(4);
  });
  it('skips weekly offs', () => {
    const r = count({ from: '2026-11-13', to: '2026-11-17' });
    // Fri 13, Sat 14, Sun 15 (off), Mon 16, Tue 17
    expect(r.totalMilli).toBe(4000);
    expect(r.days.find((d) => d.date === '2026-11-15')!.skipped).toBe('weekly_off');
  });
  it('counts a single half day, and nothing when the day is skipped', () => {
    expect(
      count({
        from: '2026-11-10',
        to: '2026-11-10',
        startPortion: 'second_half',
        endPortion: 'second_half',
      }).totalMilli,
    ).toBe(500);
    expect(count({ from: '2026-11-11', to: '2026-11-11' }).totalMilli).toBe(0);
    expect(count({ from: '2026-11-15', to: '2026-11-15' }).totalMilli).toBe(0);
  });
  it('lets the rules decide what to skip', () => {
    expect(count({ rules: { skipWeeklyOffs: true, skipHolidays: false } }).totalMilli).toBe(5000);
    expect(
      count({
        from: '2026-11-13',
        to: '2026-11-17',
        rules: { skipWeeklyOffs: false, skipHolidays: true },
      }).totalMilli,
    ).toBe(5000);
  });
  it('has one seam for later rules: adjust receives the default days', () => {
    const r = count({
      rules: {
        skipWeeklyOffs: true,
        skipHolidays: true,
        adjust: (days) =>
          days.map((d) => (d.skipped === 'holiday' ? { ...d, skipped: null, milliDays: 1000 } : d)),
      },
    });
    expect(r.totalMilli).toBe(5000);
  });
  it('refuses a backwards range and portions that do not fit', () => {
    expect(() => count({ from: '2026-11-13', to: '2026-11-09' })).toThrow('badRange');
    expect(() => count({ startPortion: 'first_half' })).toThrow('badPortions');
    expect(() => count({ endPortion: 'second_half' })).toThrow('badPortions');
    expect(() =>
      count({
        from: '2026-11-10',
        to: '2026-11-10',
        startPortion: 'full',
        endPortion: 'first_half',
      }),
    ).toThrow('badPortions');
  });
  it('validates portions', () => {
    expect(validatePortions('2026-11-09', '2026-11-10', 'second_half', 'first_half')).toBeNull();
    expect(validatePortions('2026-11-09', '2026-11-09', 'first_half', 'first_half')).toBeNull();
  });
});

describe('overlap', () => {
  const r = (fromDate: string, toDate: string, startPortion = 'full', endPortion = 'full') =>
    ({ fromDate, toDate, startPortion, endPortion }) as Parameters<typeof requestsOverlap>[0];
  it('detects shared days and ignores separate ones', () => {
    expect(requestsOverlap(r('2026-11-09', '2026-11-11'), r('2026-11-11', '2026-11-12'))).toBe(
      true,
    );
    expect(requestsOverlap(r('2026-11-09', '2026-11-10'), r('2026-11-11', '2026-11-12'))).toBe(
      false,
    );
    expect(requestsOverlap(r('2026-11-09', '2026-11-20'), r('2026-11-12', '2026-11-13'))).toBe(
      true,
    );
  });
  it('lets two different half days of one day coexist', () => {
    const am = r('2026-11-10', '2026-11-10', 'first_half', 'first_half');
    const pm = r('2026-11-10', '2026-11-10', 'second_half', 'second_half');
    expect(requestsOverlap(am, pm)).toBe(false);
    expect(requestsOverlap(am, am)).toBe(true);
    expect(requestsOverlap(am, r('2026-11-10', '2026-11-10'))).toBe(true);
  });
  it('handles a request ending in the first half meeting one starting in the second', () => {
    expect(
      requestsOverlap(
        r('2026-11-09', '2026-11-10', 'full', 'first_half'),
        r('2026-11-10', '2026-11-12', 'second_half', 'full'),
      ),
    ).toBe(false);
  });
});

describe('days as text', () => {
  it('formats and parses thousandths', () => {
    expect(formatDays(2500)).toBe('2.5');
    expect(formatDays(1000)).toBe('1');
    expect(formatDays(250)).toBe('0.25');
    expect(formatDays(-500)).toBe('-0.5');
    expect(parseDays('2.5')).toBe(2500);
    expect(parseDays('-1')).toBe(-1000);
    expect(parseDays('0.125')).toBe(125);
    expect(parseDays('abc')).toBeNull();
    expect(parseDays('1.2345')).toBeNull();
  });
});

describe('balance', () => {
  const line = (
    id: string,
    kind: LedgerLine['kind'],
    milliDays: number,
    over: Partial<LedgerLine> = {},
  ): LedgerLine => ({
    id,
    kind,
    milliDays,
    effectiveOn: '2026-01-01',
    expiresOn: null,
    sourceId: null,
    ...over,
  });
  it('is the sum of the entries', () => {
    expect(
      sumBalance([
        line('a', 'credit', 12_000),
        line('b', 'debit', -2500),
        line('c', 'adjustment', -500),
      ]),
    ).toBe(9000);
  });
  it('matches debits against the credit that lapses first', () => {
    const lines = [
      line('late', 'credit', 1000, { expiresOn: '2026-12-31', effectiveOn: '2026-02-01' }),
      line('early', 'credit', 1000, { expiresOn: '2026-06-30', effectiveOn: '2026-03-01' }),
      line('use', 'debit', -1000),
    ];
    const r = creditRemainders(lines);
    expect(r.find((c) => c.id === 'early')!.remainingMilli).toBe(0);
    expect(r.find((c) => c.id === 'late')!.remainingMilli).toBe(1000);
  });
  it('does not count what an expiry entry already removed', () => {
    const lines = [
      line('c', 'credit', 1000, { expiresOn: '2026-06-30' }),
      line('x', 'expiry', -1000, { sourceId: 'c' }),
    ];
    expect(creditRemainders(lines)[0]!.remainingMilli).toBe(0);
    expect(sumBalance(lines)).toBe(0);
  });
  it('does not offer a credit that is past its expiry', () => {
    const lines = [
      line('c', 'credit', 1000, { expiresOn: '2026-06-30' }),
      line('d', 'credit', 2000),
    ];
    expect(availableMilli(lines, '2026-06-30')).toBe(3000);
    expect(availableMilli(lines, '2026-07-01')).toBe(2000);
  });
  it('checks a request against the balance and what already waits for approval', () => {
    expect(
      checkBalance({
        mode: 'block',
        availableMilli: 3000,
        pendingMilli: 1000,
        requestedMilli: 2000,
      }),
    ).toEqual({ ok: true });
    expect(
      checkBalance({
        mode: 'block',
        availableMilli: 3000,
        pendingMilli: 1500,
        requestedMilli: 2000,
      }),
    ).toEqual({ ok: false, code: 'insufficient', shortMilli: 500 });
    expect(
      checkBalance({ mode: 'none', availableMilli: 0, pendingMilli: 0, requestedMilli: 9000 }),
    ).toEqual({ ok: true });
  });
});
