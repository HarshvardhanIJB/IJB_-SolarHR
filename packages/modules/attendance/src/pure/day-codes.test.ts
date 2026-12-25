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

/** A company's codes, as an example the model must hold. */
const company: DayCode[] = (
  [
    ['present', 'P', 'Present'],
    ['work_from_home', 'WFH', 'Work from home'],
    ['on_duty', 'OD', 'Outdoor'],
    ['half_day', 'HF', 'Half day leave'],
    ['half_day_leave', 'HF', 'Half day leave'],
    ['absent', 'A', 'Absent'],
    ['weekly_off', 'WO', 'Weekly Off'],
    ['holiday', 'H', 'Holiday'],
    ['optional_holiday', 'OPH', 'Optional Holiday'],
    ['comp_off', 'CO', 'Comp Off'],
    ['leave', 'L', 'Leave'],
    ['leave_unpaid', 'LWP', 'Leave without pay'],
    ['leave:EL', 'PL', 'Privilege Leave'],
    ['leave:SL', 'SL', 'Sick Leave'],
    ['leave:CL', 'CL', 'Casual Leave'],
  ] as const
).map(([situation, code, name]) => ({ situation, code, name }));

const taken = (typeCode: string, category: string, paid = true): LeaveDayDetail[] => [
  { typeCode, category, paid, milliDays: 1000 },
];
const code = (status: string, flags: string[] = [], leave: LeaveDayDetail[] = []) =>
  codeForDay(company, { status, flags }, leave)?.code;

describe('day codes', () => {
  it('gives each situation the company’s code', () => {
    expect(code('present')).toBe('P');
    expect(code('on_duty')).toBe('OD');
    expect(code('absent')).toBe('A');
    expect(code('weekly_off')).toBe('WO');
    expect(code('holiday')).toBe('H');
    expect(code('half_day')).toBe('HF');
    expect(code('present', ['half_day_leave'])).toBe('HF');
  });

  it('tells leave apart by type, comp off, optional holiday and leave without pay', () => {
    expect(code('on_leave', [], taken('EL', 'earned'))).toBe('PL');
    expect(code('on_leave', [], taken('SL', 'sick'))).toBe('SL');
    expect(code('on_leave', [], taken('CL', 'casual'))).toBe('CL');
    expect(code('on_leave', [], taken('CO', 'comp_off'))).toBe('CO');
    expect(code('on_leave', [], taken('OH', 'optional_holiday'))).toBe('OPH');
    expect(code('on_leave', [], taken('LOP', 'unpaid', false))).toBe('LWP');
    expect(code('on_leave', [], taken('ML', 'maternity'))).toBe('L');
    // Nothing known about the leave: the general code.
    expect(code('on_leave')).toBe('L');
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
    const clash = company.map((c) => (c.situation === 'absent' ? { ...c, code: 'P' } : c));
    expect(validateDayCodes(clash)).toContainEqual({
      problem: 'sameCodeTwoNames',
      situation: 'absent',
    });
    const long = company.map((c) => (c.situation === 'absent' ? { ...c, code: 'ABSENT!' } : c));
    expect(validateDayCodes(long)).toContainEqual({ problem: 'badCode', situation: 'absent' });
    expect(legendOf(company).filter((x) => x.code === 'HF')).toHaveLength(1);
  });
});
