import { describe, expect, it } from 'vitest';
import { datesIn, weekRange, weekdayOf } from './dates';
import { availableMinutes, dayKind, shiftMinutes, type DayFacts } from './day';
import { decimalHours, formatHours, parseHours } from './hours';
import {
  attendanceTrends,
  hoursByProject,
  totalUtilisation,
  utilisationBy,
  utilisationPercent,
  type PersonInfo,
} from './report';
import {
  compareWithAttendance,
  JOINED_NOTE_MAX,
  oneLineEach,
  sameDay,
  unsentHours,
  validateWeek,
  weekChanges,
  type EntryInput,
} from './week';

const ZONE = 'Asia/Kolkata';
// Monday 7 to Sunday 13 December 2026.
const WEEK = datesIn({ from: '2026-12-07', to: '2026-12-13' });
const day = (date: string, over: Partial<DayFacts> = {}): DayFacts => ({
  date,
  employed: true,
  shiftMinutes: 480,
  weeklyOff: weekdayOf(date) === 7,
  holiday: null,
  leave: null,
  ...over,
});
const available = (days: DayFacts[]) => days.reduce((sum, d) => sum + availableMinutes(d), 0);
const entry = (date: string, minutes: number, over: Partial<EntryInput> = {}): EntryInput => ({
  date,
  projectCode: 'SITE-ALPHA',
  taskId: null,
  minutes,
  note: null,
  ...over,
});

describe('weeks', () => {
  it('starts on the configured weekday', () => {
    expect(weekRange('2026-12-10', 1)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(weekRange('2026-12-07', 1)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(weekRange('2026-12-10', 6)).toEqual({ from: '2026-12-05', to: '2026-12-11' });
    expect(weekRange('2027-01-01', 1)).toEqual({ from: '2026-12-28', to: '2027-01-03' });
  });

  it('keeps a recorded week, and cuts a new one short rather than overlap it', () => {
    const recorded = [{ from: '2026-12-07', to: '2026-12-13' }];
    // The start day is now Saturday.
    expect(weekRange('2026-12-12', 6, recorded)).toEqual(recorded[0]);
    expect(weekRange('2026-12-15', 6, recorded)).toEqual({ from: '2026-12-14', to: '2026-12-18' });
    expect(weekRange('2026-12-05', 6, recorded)).toEqual({ from: '2026-12-05', to: '2026-12-06' });
  });
});

describe('available time', () => {
  it('a full week of an office shift', () => {
    expect(available(WEEK.map((d) => day(d)))).toBe(6 * 480);
  });

  it('a part-week joiner has only the days from joining', () => {
    const days = WEEK.map((d) => day(d, { employed: d >= '2026-12-10' }));
    expect(available(days)).toBe(3 * 480);
    expect(dayKind(days[0]!)).toBe('not_employed');
  });

  it('a leaver mid-week has nothing after the last working day', () => {
    const days = WEEK.map((d) => day(d, { employed: d <= '2026-12-09' }));
    expect(available(days)).toBe(3 * 480);
  });

  it('a half day of leave leaves half a shift; a full day none', () => {
    const half = day('2026-12-08', { leave: { portion: 'first_half', label: 'Casual leave' } });
    const full = day('2026-12-09', { leave: { portion: 'full', label: 'Sick leave' } });
    expect(dayKind(half)).toBe('half_leave');
    expect(availableMinutes(half)).toBe(240);
    expect(availableMinutes(full)).toBe(0);
    expect(availableMinutes(day('2026-12-08', { shiftMinutes: 455, leave: half.leave }))).toBe(227);
  });

  it('a holiday on a working day holds nothing, whatever else the day has', () => {
    const holiday = day('2026-12-09', {
      holiday: 'Founders’ Day',
      leave: { portion: 'full', label: 'Sick leave' },
    });
    expect(dayKind(holiday)).toBe('holiday');
    expect(availableMinutes(holiday)).toBe(0);
  });

  it('a night shift across midnight counts on the day it starts', () => {
    const night = {
      start: '22:00',
      end: '06:00',
      breaks: [{ start: '02:00', end: '02:30', paid: false }],
    };
    expect(shiftMinutes('2026-12-09', night, ZONE)).toBe(450);
    const overMidnightBreak = {
      start: '20:00',
      end: '05:00',
      breaks: [{ start: '23:45', end: '00:15', paid: false }],
    };
    expect(shiftMinutes('2026-12-31', overMidnightBreak, ZONE)).toBe(510);
  });

  it('paid breaks stay inside the shift, and a day without a shift holds nothing', () => {
    const office = {
      start: '09:30',
      end: '18:00',
      breaks: [{ start: '13:00', end: '13:30', paid: true }],
    };
    expect(shiftMinutes('2026-12-09', office, ZONE)).toBe(510);
    expect(dayKind(day('2026-12-09', { shiftMinutes: 0 }))).toBe('no_shift');
  });
});

describe('hours', () => {
  it('reads what people type', () => {
    expect(parseHours('7.5')).toBe(450);
    expect(parseHours('7,5')).toBe(450);
    expect(parseHours('7:30')).toBe(450);
    expect(parseHours('7h 30')).toBe(450);
    expect(parseHours('8')).toBe(480);
    expect(parseHours('.5')).toBe(30);
    expect(parseHours('')).toBe(0);
    expect(parseHours('eight')).toBeNull();
    expect(parseHours('7:75')).toBeNull();
    expect(parseHours('-2')).toBeNull();
  });

  it('writes them back', () => {
    expect(formatHours(450)).toBe('7:30');
    expect(formatHours(5)).toBe('0:05');
    expect(formatHours(-30)).toBe('-0:30');
    expect(decimalHours(450)).toBe(7.5);
    expect(decimalHours(20)).toBe(0.33);
  });
});

describe('checking a week', () => {
  const base = {
    dates: WEEK,
    today: '2026-12-10',
    employed: new Set(WEEK),
    maxDayMinutes: 960,
  };

  it('accepts two tasks of one project on a day', () => {
    const entries = [entry('2026-12-08', 240), entry('2026-12-08', 240, { taskId: 'task-1' })];
    expect(validateWeek({ ...base, entries, breaks: [] })).toEqual([]);
  });

  it('refuses the future, another week, the same line twice and a day beyond the maximum', () => {
    const entries = [
      entry('2026-12-11', 60),
      entry('2026-12-20', 60),
      entry('2026-12-08', 600),
      entry('2026-12-08', 600, { projectCode: 'SITE-BETA' }),
      entry('2026-12-09', 60),
      entry('2026-12-09', 60),
      entry('2026-12-07', 0),
    ];
    const codes = validateWeek({ ...base, entries, breaks: [] }).map((p) => `${p.code}:${p.date}`);
    expect(codes.sort()).toEqual([
      'dayTooLong:2026-12-08',
      'duplicate:2026-12-09',
      'future:2026-12-11',
      'minutes:2026-12-07',
      'outsideWeek:2026-12-20',
    ]);
  });

  it('refuses a day before joining', () => {
    const problems = validateWeek({
      ...base,
      employed: new Set(WEEK.slice(3)),
      entries: [entry('2026-12-08', 60)],
      breaks: [{ date: '2026-12-09', minutes: 30 }],
    });
    expect(problems.map((p) => p.code)).toEqual(['notEmployed', 'notEmployed']);
  });

  it('flags a difference from attendance beyond the tolerance only', () => {
    expect(compareWithAttendance(480, 450, 30)).toBe('within');
    expect(compareWithAttendance(481, 450, 30)).toBe('more');
    expect(compareWithAttendance(400, 450, 30)).toBe('less');
    expect(compareWithAttendance(400, null, 30)).toBe('none');
  });

  it('shows hours moved between projects, though the day total is the same', () => {
    const before = { entries: [entry('2026-12-07', 480)], breaks: [] };
    const after = {
      entries: [entry('2026-12-07', 480, { projectCode: 'SITE-BETA' })],
      breaks: [{ date: '2026-12-07', minutes: 30 }],
    };
    expect(weekChanges(WEEK, before, after)).toEqual([
      {
        date: '2026-12-07',
        line: { projectCode: 'SITE-ALPHA', taskId: null },
        before: 480,
        after: 0,
      },
      {
        date: '2026-12-07',
        line: { projectCode: 'SITE-BETA', taskId: null },
        before: 0,
        after: 480,
      },
      { date: '2026-12-07', line: null, before: 0, after: 30 },
    ]);
    expect(weekChanges(WEEK, before, before)).toEqual([]);
  });

  it('knows whether a day changed', () => {
    const a = { entries: [entry('2026-12-08', 60)], breaks: [{ date: '2026-12-08', minutes: 0 }] };
    expect(sameDay('2026-12-08', a, { entries: [entry('2026-12-08', 60)], breaks: [] })).toBe(true);
    expect(sameDay('2026-12-08', a, { entries: [entry('2026-12-08', 90)], breaks: [] })).toBe(
      false,
    );
    expect(sameDay('2026-12-08', a, { ...a, breaks: [{ date: '2026-12-08', minutes: 30 }] })).toBe(
      false,
    );
    expect(sameDay('2026-12-09', a, { entries: [], breaks: [] })).toBe(true);
  });
});

describe('productivity', () => {
  const people: PersonInfo[] = [
    { personId: 'a', name: 'Asha Demo', teamId: 'm', teamName: 'Meera Demo' },
    { personId: 'b', name: 'Bala Demo', teamId: 'm', teamName: 'Meera Demo' },
    { personId: 'c', name: 'Chitra Demo', teamId: null, teamName: null },
  ];
  const rows = [
    { personId: 'a', date: '2026-12-07', projectCode: 'SITE-ALPHA', minutes: 300 },
    { personId: 'a', date: '2026-12-08', projectCode: 'SITE-BETA', minutes: 180 },
    { personId: 'b', date: '2026-12-07', projectCode: 'SITE-ALPHA', minutes: 240 },
  ];
  const have = new Map([
    ['a', 960],
    ['b', 480],
    ['c', 0],
  ]);

  it('sums by project with the people on each', () => {
    expect(hoursByProject(rows, new Map([['SITE-ALPHA', 'Demo Site Alpha']]))).toEqual([
      { key: 'SITE-ALPHA', name: 'Demo Site Alpha', minutes: 540, people: 2 },
      { key: 'SITE-BETA', name: 'SITE-BETA', minutes: 180, people: 1 },
    ]);
  });

  it('utilisation by person and team; nothing available is not a percentage', () => {
    expect(utilisationBy(people, rows, have, 'person').map((r) => [r.key, r.utilisation])).toEqual([
      ['a', 50],
      ['b', 50],
      ['c', null],
    ]);
    const teams = utilisationBy(people, rows, have, 'team', 'No manager');
    expect(teams.map((r) => [r.name, r.loggedMinutes, r.availableMinutes])).toEqual([
      ['Meera Demo', 720, 1440],
      ['No manager', 0, 0],
    ]);
    expect(totalUtilisation(teams)).toEqual({
      loggedMinutes: 720,
      availableMinutes: 1440,
      utilisation: 50,
    });
    expect(utilisationPercent(100, 300)).toBe(33.3);
  });

  it('a viewer who is given fewer rows gets smaller totals', () => {
    const own = utilisationBy(
      people.filter((p) => p.personId === 'a'),
      rows.filter((r) => r.personId === 'a'),
      have,
      'person',
    );
    expect(totalUtilisation(own).loggedMinutes).toBe(480);
  });

  it('attendance per team and week', () => {
    const trends = attendanceTrends(
      people,
      [
        { personId: 'a', date: '2026-12-07', status: 'present', workedMinutes: 500, late: true },
        { personId: 'b', date: '2026-12-07', status: 'half_day', workedMinutes: 260, late: false },
        { personId: 'a', date: '2026-12-08', status: 'on_leave', workedMinutes: 0, late: false },
        { personId: 'b', date: '2026-12-08', status: 'absent', workedMinutes: 0, late: false },
        { personId: 'a', date: '2026-12-13', status: 'weekly_off', workedMinutes: 0, late: false },
        { personId: 'z', date: '2026-12-08', status: 'present', workedMinutes: 1, late: false },
      ],
      (date) => weekRange(date, 1).from,
    );
    expect(trends).toEqual([
      {
        teamId: 'm',
        teamName: 'Meera Demo',
        weekFrom: '2026-12-07',
        presentDays: 1.5,
        leaveDays: 1,
        absentDays: 1.5,
        lateDays: 1,
        averageWorkedMinutes: 380,
      },
    ]);
  });
});

describe('hours typed on a day that closed before they were sent', () => {
  const line = (date: string, minutes: number, projectCode = 'A', note: string | null = null) => ({
    date,
    projectCode,
    taskId: null,
    minutes,
    note,
  });
  const closed = new Set(['2026-08-27', '2026-08-28']);
  const sent = [line('2026-08-27', 60, 'A', 'Survey'), line('2026-08-28', 60)];

  it('keeps what a sent line grew by and a new line whole, on closed days only', () => {
    const written = [
      line('2026-08-24', 90),
      line('2026-08-27', 90, 'A', 'Survey'),
      line('2026-08-27', 45, 'B', 'Drawings'),
      line('2026-08-28', 30),
    ];
    expect(unsentHours(written, sent, closed, [])).toEqual([
      { ...line('2026-08-27', 30), leftOut: true },
      { ...line('2026-08-27', 45, 'B', 'Drawings'), leftOut: true },
    ]);
  });

  it('keeps what an earlier send set aside, and does not count it twice', () => {
    const kept = [{ ...line('2026-08-27', 30), leftOut: true }];
    expect(unsentHours(sent, sent, closed, kept)).toEqual(kept);
  });

  it('keeps both notes where the two parts of a cell say different things', () => {
    const [cell] = oneLineEach([
      line('2026-08-27', 60, 'A', 'Survey'),
      line('2026-08-27', 30, 'A', 'Extra hour on the roof'),
    ]);
    expect(cell).toMatchObject({ minutes: 90, note: 'Survey; Extra hour on the roof' });
  });

  it('keeps two long notes whole, and refuses the week with words rather than cutting them', () => {
    const [cell] = oneLineEach([
      line('2026-12-07', 60, 'A', 'x'.repeat(200)),
      line('2026-12-07', 30, 'A', 'y'.repeat(200)),
    ]);
    expect(cell!.note).toBe(`${'x'.repeat(200)}; ${'y'.repeat(200)}`);
    expect(cell!.note!.length).toBeLessThanOrEqual(JOINED_NOTE_MAX);
    const problems = validateWeek({
      entries: [cell!],
      breaks: [],
      dates: WEEK,
      today: '2026-12-13',
      employed: new Set(WEEK),
      maxDayMinutes: 960,
    });
    expect(problems.map((p) => p.code)).toEqual(['noteTooLong']);
  });

  it('shows the two as one cell, and compares only what counts', () => {
    const both = [...sent, { ...line('2026-08-27', 30), leftOut: true }];
    expect(oneLineEach(both)).toEqual([line('2026-08-27', 90, 'A', 'Survey'), sent[1]]);
    expect(
      weekChanges(['2026-08-27'], { entries: sent, breaks: [] }, { entries: both, breaks: [] }),
    ).toEqual([]);
  });
});
