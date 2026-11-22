import { describe, expect, it } from 'vitest';
import {
  addDays,
  countDays,
  formatDays,
  generatePeriods,
  parseDays,
  periodContaining,
  type CycleSettings,
} from './index';

const cycle = (over: Partial<CycleSettings> = {}): CycleSettings => ({
  id: 's1',
  effectiveFrom: '2025-01-01',
  effectiveTo: null,
  startDay: 26,
  cutOffDays: 5,
  reminderDays: [3, 1, 0],
  ...over,
});

describe('period generation', () => {
  it('runs from the start day to the day before the next start', () => {
    const p = periodContaining([cycle()], '2026-11-10');
    expect(p).toMatchObject({ from: '2026-10-26', to: '2026-11-25', cutOffDate: '2026-11-30' });
  });

  it('puts the start day itself in the new period and the day before in the old', () => {
    expect(periodContaining([cycle()], '2026-11-26')?.from).toBe('2026-11-26');
    expect(periodContaining([cycle()], '2026-11-25')?.from).toBe('2026-10-26');
  });

  it('crosses the year end', () => {
    const p = periodContaining([cycle()], '2026-12-31');
    expect(p).toMatchObject({ from: '2026-12-26', to: '2027-01-25' });
    expect(periodContaining([cycle()], '2027-01-01')?.from).toBe('2026-12-26');
  });

  it('handles February in a common and a leap year', () => {
    expect(periodContaining([cycle()], '2027-02-10')).toMatchObject({
      from: '2027-01-26',
      to: '2027-02-25',
    });
    // 26 Feb to 25 Mar: 28 days in a common year, 29 in a leap year.
    const common = periodContaining([cycle()], '2027-03-01')!;
    expect(common).toMatchObject({ from: '2027-02-26', to: '2027-03-25' });
    expect(countDays(common.from, common.to)).toBe(28);
    const leap = periodContaining([cycle()], '2028-03-01')!;
    expect(leap).toMatchObject({ from: '2028-02-26', to: '2028-03-25' });
    expect(countDays(leap.from, leap.to)).toBe(29);
  });

  it('is the calendar month for a start day of 1', () => {
    const p = periodContaining([cycle({ startDay: 1, cutOffDays: 0 })], '2026-02-14');
    expect(p).toMatchObject({ from: '2026-02-01', to: '2026-02-28', cutOffDate: '2026-02-28' });
    expect(periodContaining([cycle({ startDay: 1 })], '2028-02-29')?.to).toBe('2028-02-29');
  });

  it('has no period before the settings start or without settings', () => {
    expect(periodContaining([cycle({ effectiveFrom: '2026-06-01' })], '2026-05-31')).toBeNull();
    expect(periodContaining([], '2026-05-31')).toBeNull();
    // The first period starts on the first start day on or after the settings begin.
    expect(periodContaining([cycle({ effectiveFrom: '2026-06-01' })], '2026-06-10')).toBeNull();
    expect(periodContaining([cycle({ effectiveFrom: '2026-06-01' })], '2026-06-26')?.from).toBe(
      '2026-06-26',
    );
  });

  it('lists every period that overlaps a range, with no gap and no overlap', () => {
    const list = generatePeriods([cycle()], { from: '2026-11-20', to: '2027-02-10' });
    expect(list.map((p) => [p.from, p.to])).toEqual([
      ['2026-10-26', '2026-11-25'],
      ['2026-11-26', '2026-12-25'],
      ['2026-12-26', '2027-01-25'],
      ['2027-01-26', '2027-02-25'],
    ]);
    for (let i = 1; i < list.length; i += 1)
      expect(addDays(list[i - 1]!.to, 1)).toBe(list[i]!.from);
  });

  it('follows a change of the start day without a gap or an overlap', () => {
    const old = cycle({ id: 'old', effectiveTo: '2026-12-31' });
    const next = cycle({ id: 'new', effectiveFrom: '2027-01-01', startDay: 1, cutOffDays: 3 });
    const list = generatePeriods([old, next], { from: '2026-10-26', to: '2027-03-31' });
    expect(list.map((p) => [p.from, p.to, p.settingsId])).toEqual([
      ['2026-10-26', '2026-11-25', 'old'],
      ['2026-11-26', '2026-12-25', 'old'],
      // 26 Dec runs to the day before the new cycle's first start (1 Jan).
      ['2026-12-26', '2026-12-31', 'old'],
      ['2027-01-01', '2027-01-31', 'new'],
      ['2027-02-01', '2027-02-28', 'new'],
      ['2027-03-01', '2027-03-31', 'new'],
    ]);
  });

  it('extends the running period to the first start of a later cycle', () => {
    const old = cycle({ id: 'old', effectiveTo: '2027-01-10' });
    const next = cycle({ id: 'new', effectiveFrom: '2027-01-11', startDay: 5 });
    const list = generatePeriods([old, next], { from: '2026-12-26', to: '2027-02-05' });
    expect(list.map((p) => [p.from, p.to])).toEqual([
      ['2026-12-26', '2027-02-04'],
      ['2027-02-05', '2027-03-04'],
    ]);
  });

  it('every day of a long range belongs to exactly one period', () => {
    const list = generatePeriods([cycle()], { from: '2025-02-01', to: '2028-04-30' });
    let day = list[0]!.from;
    for (const p of list) {
      expect(p.from).toBe(day);
      day = addDays(p.to, 1);
    }
    for (const sample of ['2025-12-31', '2026-02-28', '2027-12-26', '2028-02-29']) {
      const p = periodContaining([cycle()], sample)!;
      expect(list.filter((x) => x.from <= sample && x.to >= sample)).toEqual([p]);
    }
  });
});

describe('day counts as exact decimals', () => {
  it('formats and parses thousandths', () => {
    expect(formatDays(0)).toBe('0');
    expect(formatDays(500)).toBe('0.5');
    expect(formatDays(1500)).toBe('1.5');
    expect(formatDays(12000)).toBe('12');
    expect(formatDays(250)).toBe('0.25');
    expect(formatDays(1)).toBe('0.001');
    expect(parseDays('1.5')).toBe(1500);
    expect(parseDays('0.25')).toBe(250);
    expect(parseDays('7')).toBe(7000);
    expect(() => parseDays('1.5555')).toThrow();
    expect(() => formatDays(1.5)).toThrow();
    expect(() => formatDays(-1)).toThrow();
  });
});
