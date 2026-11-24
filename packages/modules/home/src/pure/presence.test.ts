import { describe, expect, it } from 'vitest';
import { countPresence, presenceOf, sortByPresence } from './presence';
import { layoutCalendar, type CalendarEntry } from './calendar';

describe('presence', () => {
  it('reads the day record: status and the "not in yet" flag', () => {
    expect(presenceOf({ status: 'present', flags: [] })).toBe('in');
    expect(presenceOf({ status: 'absent', flags: ['not_in_yet'] })).toBe('not_yet');
    expect(presenceOf({ status: 'work_from_home', flags: [] })).toBe('wfh');
    expect(presenceOf({ status: 'on_duty', flags: [] })).toBe('on_duty');
    expect(presenceOf({ status: 'half_day', flags: [] })).toBe('half_day');
    expect(presenceOf({ status: 'on_leave', flags: [] })).toBe('on_leave');
    expect(presenceOf({ status: 'absent', flags: [] })).toBe('absent');
    expect(presenceOf({ status: 'weekly_off', flags: [] })).toBe('off');
    expect(presenceOf({ status: 'holiday', flags: [] })).toBe('off');
    expect(presenceOf(undefined)).toBe('unknown');
    expect(presenceOf({ status: 'something_new', flags: [] })).toBe('unknown');
  });

  it('counts people at work (in, wfh, on duty, half day) as in', () => {
    const counts = countPresence([
      'in',
      'wfh',
      'on_duty',
      'half_day',
      'on_leave',
      'not_yet',
      'absent',
      'off',
      'unknown',
    ]);
    expect(counts).toEqual({ in: 4, onLeave: 1, absent: 1, notYet: 1, off: 1, total: 9 });
  });

  it('sorts people at work first, then those to look at, by name', () => {
    const sorted = sortByPresence([
      { name: 'Zed', presence: 'on_leave' as const },
      { name: 'Bea', presence: 'in' as const },
      { name: 'Al', presence: 'not_yet' as const },
      { name: 'Ann', presence: 'in' as const },
    ]);
    expect(sorted.map((x) => x.name)).toEqual(['Ann', 'Bea', 'Al', 'Zed']);
  });
});

describe('team calendar layout', () => {
  const entries: CalendarEntry[] = [
    {
      id: 'l1',
      kind: 'leave',
      from: '2026-11-25',
      to: '2026-11-27',
      title: 'Asha',
      detail: 'Casual leave',
    },
    { id: 'h1', kind: 'holiday', from: '2026-11-26', to: '2026-11-26', title: 'Founders day' },
    { id: 'j1', kind: 'joiner', from: '2026-12-01', to: '2026-12-01', title: 'Bala' },
    { id: 'p1', kind: 'probation_end', from: '2027-01-10', to: '2027-01-10', title: 'Chetan' },
  ];

  it('lists only days with something, multi-day leave on every day, leave before holidays', () => {
    const days = layoutCalendar(entries, { from: '2026-11-24', to: '2026-12-05' });
    expect(days.map((d) => d.date)).toEqual([
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-12-01',
    ]);
    expect(days[1]!.entries.map((e) => e.id)).toEqual(['l1', 'h1']);
  });

  it('leaves out what falls outside the window', () => {
    expect(layoutCalendar(entries, { from: '2026-11-24', to: '2026-11-24' })).toEqual([]);
  });
});
