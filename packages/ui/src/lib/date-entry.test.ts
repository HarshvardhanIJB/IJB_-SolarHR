import { describe, expect, it } from 'vitest';
import { birthDateStart, clampDate, parseDayFirst, yearRange } from './dates';

describe('parseDayFirst: a date typed day first', () => {
  it.each([
    ['05/10/2026', '2026-10-05'],
    ['5-10-2026', '2026-10-05'],
    ['5.10.2026', '2026-10-05'],
    ['5 10 2026', '2026-10-05'],
    ['05102026', '2026-10-05'],
    ['5 Oct 2026', '2026-10-05'],
    ['5 Sept 2026', '2026-09-05'],
    [' 14 March 1986 ', '1986-03-14'],
    ['29/02/2028', '2028-02-29'],
  ])('reads %s as %s', (typed, iso) => {
    expect(parseDayFirst(typed)).toBe(iso);
  });

  it.each([
    '',
    '5/10/26',
    '5/10/202',
    '2003199',
    '2026-10-05',
    '31/04/2026',
    '29/02/2026',
    '5/13/2026',
    '0/10/2026',
    '5 Foo 2026',
  ])('refuses %s', (typed) => {
    expect(parseDayFirst(typed)).toBeNull();
  });
});

describe('the years a year list offers', () => {
  const today = '2026-12-18';
  it('are those of min and max', () => {
    expect(yearRange(2026, today, '2026-01-01', '2030-12-31')).toEqual({ from: 2026, to: 2030 });
  });
  it('reach a hundred years back and twenty ahead without bounds', () => {
    expect(yearRange(2026, today)).toEqual({ from: 1926, to: 2046 });
    expect(yearRange(2026, today, undefined, today)).toEqual({ from: 1926, to: 2026 });
  });
  it('include the year on show', () => {
    expect(yearRange(1900, today).from).toBe(1900);
    expect(yearRange(2060, today).to).toBe(2060);
  });
});

describe('where a picker opens', () => {
  it('keeps the day inside min and max', () => {
    expect(clampDate('2026-12-18', '2027-01-01')).toBe('2027-01-01');
    expect(clampDate('2026-12-18', undefined, '2026-10-31')).toBe('2026-10-31');
    expect(clampDate('2026-12-18', '2026-01-01', '2026-12-31')).toBe('2026-12-18');
  });
  it('is thirty years back for a date of birth', () => {
    expect(birthDateStart('2026-12-18')).toBe('1996-12-18');
    expect(birthDateStart('2028-02-29')).toBe('1998-02-28');
  });
});
