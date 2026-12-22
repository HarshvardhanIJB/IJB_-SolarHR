import { describe, expect, it } from 'vitest';
import { weekdayLabels, weekdayName } from './dates';
import { formatDate, formatMonth, formatMonthName } from './format';

/** Runs `check` with the process in each zone: east of UTC, west of it, and on the far side. */
function inZones(check: () => void) {
  const before = process.env.TZ;
  try {
    for (const zone of [
      'America/Los_Angeles',
      'Pacific/Honolulu',
      'Asia/Kolkata',
      'Pacific/Kiritimati',
    ]) {
      process.env.TZ = zone;
      check();
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

describe('one spelling of September', () => {
  it('is "Sept" in a date, a month and a month name', () => {
    expect(formatDate('2026-09-18', 'en')).toBe('18 Sept 2026');
    expect(formatDate('2026-09-18', 'en', 'short')).toBe('18 Sept');
    expect(formatMonth('2026-09', 'en')).toBe('Sept 2026');
    expect(formatMonth('2026-09-18', 'en', true)).toBe('September 2026');
    expect(formatMonthName(9, 'en')).toBe('Sept');
    expect(formatMonthName(10, 'en')).toBe('Oct');
  });
});

describe('weekday names are the same in every zone', () => {
  it('names the weekday of a calendar date', () => {
    inZones(() => {
      expect(weekdayName('2026-10-05', 'en')).toBe('Mon');
      expect(weekdayName('2026-10-05', 'en', 'long')).toBe('Monday');
      expect(weekdayName('2026-10-11', 'en')).toBe('Sun');
    });
  });
  it('labels the columns of a week starting on Monday or Sunday', () => {
    inZones(() => {
      expect(weekdayLabels('en', 1, 'short')).toEqual([
        'Mon',
        'Tue',
        'Wed',
        'Thu',
        'Fri',
        'Sat',
        'Sun',
      ]);
      expect(weekdayLabels('en', 0, 'short')[0]).toBe('Sun');
    });
  });
});
