import { describe, expect, it } from 'vitest';
import {
  DAY_SITUATIONS,
  DEFAULT_DAY_CODES,
  codeForDay,
  legendOf,
  validateDayCodes,
  type DayCode,
  type LeaveDayDetail,
} from './day-codes';

/** A company's codes, as an example the model must hold; every one invented. */
const company: DayCode[] = (
  [
    ['present', 'PR', 'On the job'],
    ['work_from_home', 'WH', 'Home working'],
    ['on_duty', 'FD', 'Field duty'],
    ['half_day', 'HD', 'Part day'],
    ['half_day_leave', 'HD', 'Part day'],
    ['absent', 'AB', 'Not in'],
    ['weekly_off', 'RD', 'Rest day'],
    ['holiday', 'PH', 'Public holiday'],
    ['optional_holiday', 'FH', 'Floating holiday'],
    ['comp_off', 'TL', 'Time in lieu'],
    ['leave', 'OL', 'Other leave'],
    ['leave_unpaid', 'NP', 'Unpaid days'],
    ['leave:EL', 'AL', 'Annual leave'],
    ['leave:SL', 'ML', 'Medical leave'],
    ['leave:CL', 'SH', 'Short leave'],
  ] as const
).map(([situation, code, name]) => ({ situation, code, name }));

const taken = (typeCode: string, category: string, paid = true): LeaveDayDetail[] => [
  { typeCode, category, paid, milliDays: 1000 },
];
const code = (status: string, flags: string[] = [], leave: LeaveDayDetail[] = []) =>
  codeForDay(company, { status, flags }, leave)?.code;

describe('day codes', () => {
  it('gives each situation the company’s code', () => {
    expect(code('present')).toBe('PR');
    expect(code('on_duty')).toBe('FD');
    expect(code('absent')).toBe('AB');
    expect(code('weekly_off')).toBe('RD');
    expect(code('holiday')).toBe('PH');
    expect(code('half_day')).toBe('HD');
    expect(code('present', ['half_day_leave'])).toBe('HD');
  });

  it('tells leave apart by type, comp off, optional holiday and leave without pay', () => {
    expect(code('on_leave', [], taken('EL', 'earned'))).toBe('AL');
    expect(code('on_leave', [], taken('SL', 'sick'))).toBe('ML');
    expect(code('on_leave', [], taken('CL', 'casual'))).toBe('SH');
    expect(code('on_leave', [], taken('CO', 'comp_off'))).toBe('TL');
    expect(code('on_leave', [], taken('OH', 'optional_holiday'))).toBe('FH');
    expect(code('on_leave', [], taken('LOP', 'unpaid', false))).toBe('NP');
    expect(code('on_leave', [], taken('ML', 'maternity'))).toBe('OL');
    // Nothing known about the leave: the general code.
    expect(code('on_leave')).toBe('OL');
  });

  it('starts from the codes the attendance calendar prints today', () => {
    const standard = (status: string) => codeForDay(DEFAULT_DAY_CODES, { status, flags: [] })?.code;
    expect(
      ['present', 'half_day', 'absent', 'weekly_off', 'holiday', 'on_leave'].map(standard),
    ).toEqual(['P', 'H', 'A', 'WO', 'HL', 'L']);
    expect(['work_from_home', 'on_duty'].map(standard)).toEqual(['WF', 'OD']);
    expect(validateDayCodes(DEFAULT_DAY_CODES)).toEqual([]);
  });

  it('needs every situation, short codes, and one meaning per code', () => {
    expect(validateDayCodes(company)).toEqual([]);
    expect(validateDayCodes(company.slice(1))).toContainEqual({
      problem: 'missing',
      situation: DAY_SITUATIONS[0],
    });
    const clash = company.map((c) => (c.situation === 'absent' ? { ...c, code: 'PR' } : c));
    expect(validateDayCodes(clash)).toContainEqual({
      problem: 'sameCodeTwoNames',
      situation: 'absent',
    });
    const long = company.map((c) => (c.situation === 'absent' ? { ...c, code: 'ABSENT!' } : c));
    expect(validateDayCodes(long)).toContainEqual({ problem: 'badCode', situation: 'absent' });
    expect(legendOf(company).filter((x) => x.code === 'HD')).toHaveLength(1);
  });
});
