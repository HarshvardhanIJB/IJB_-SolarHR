import { ValidationError, type ScopedSession } from '@solarhr/core';
import { registerReport, type Filter, type Row } from '@solarhr/module-reports/registry';
import { addDays, daysBetween } from '@solarhr/module-reports/pure';
import { MAX_RANGE_DAYS } from './constants';
import { attendancePermissions as p } from './permissions';
import { teamGrid, type TeamGrid } from './records';

/*
 * The attendance module's reports (WP-60), both worked out from the team view's own read, so a
 * report and that screen agree. Like the team view they leave the viewer out: a person's own days
 * are on "My attendance".
 */

const cache = new WeakMap<ScopedSession, Map<string, Promise<TeamGrid>>>();

function grid(s: ScopedSession, filters: Readonly<Record<string, string>>): Promise<TeamGrid> {
  const from = filters.from!;
  const to = filters.to!;
  if (from > to || daysBetween(from, to) >= MAX_RANGE_DAYS)
    throw new ValidationError('errors.reports.period');
  let mine = cache.get(s);
  if (!mine) cache.set(s, (mine = new Map()));
  const key = `${from}:${to}`;
  let pending = mine.get(key);
  if (!pending) mine.set(key, (pending = teamGrid(s, { from, to })));
  return pending;
}

/** The day records are read up to this many; past it the days of some are missing. */
const RECORD_LIMIT = 100_000;
const cut = (data: TeamGrid) =>
  data.people.length * data.days.length >= RECORD_LIMIT
    ? 'Too many days to read at once: some are missing. Choose fewer days or one department.'
    : null;

const departmentFilter: Filter = {
  key: 'department',
  label: 'Department',
  type: 'select',
  options: async ({ s, today }) => {
    const data = await grid(s, { from: today, to: today });
    const found = new Map(
      data.people.flatMap((x) =>
        x.departmentId && x.department ? [[x.departmentId, x.department]] : [],
      ),
    );
    return [...found]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  },
};

registerReport({
  id: 'attendance.summary',
  title: 'Attendance summary',
  note: `Days by status for each person between the two dates (up to ${MAX_RANGE_DAYS} days). Your own days are not listed. Hours are the time worked as the day records hold it.`,
  group: 'time',
  anyOf: [p['attendance.record.read']],
  wide: true,
  filters: [
    { key: 'from', label: 'From', type: 'date', initial: (today) => `${today.slice(0, 7)}-01` },
    { key: 'to', label: 'To', type: 'date', initial: (today) => today },
    departmentFilter,
  ],
  columns: [
    { key: 'code', header: 'Employee code', type: 'text' },
    { key: 'name', header: 'Name', type: 'text' },
    { key: 'department', header: 'Department', type: 'text' },
    { key: 'present', header: 'Present', type: 'integer' },
    { key: 'halfDay', header: 'Half days', type: 'integer' },
    { key: 'absent', header: 'Absent', type: 'integer' },
    { key: 'leave', header: 'On leave', type: 'integer' },
    { key: 'off', header: 'Weekly offs and holidays', type: 'integer' },
    { key: 'late', header: 'Late days', type: 'integer' },
    { key: 'noCheckOut', header: 'Missed check-outs', type: 'integer' },
    { key: 'hours', header: 'Hours worked', type: 'decimal' },
  ],
  rows: async ({ s, filters }) => {
    const data = await grid(s, filters);
    const rows = data.people
      .filter((x) => !filters.department || x.departmentId === filters.department)
      .map((person): Row => {
        const cells = Object.values(person.cells);
        const count = (...statuses: string[]) =>
          cells.filter((c) => statuses.includes(c.status)).length;
        const flagged = (flag: string) =>
          cells.filter((c) => c.flags.includes(flag as never)).length;
        return {
          code: person.employeeCode,
          name: person.fullName,
          department: person.department,
          present: count('present', 'work_from_home', 'on_duty'),
          halfDay: count('half_day'),
          absent: count('absent'),
          leave: count('on_leave'),
          off: count('weekly_off', 'holiday'),
          late: flagged('late'),
          noCheckOut: flagged('missing_out'),
          hours: Math.round((cells.reduce((sum, c) => sum + c.workedMinutes, 0) / 60) * 100) / 100,
        };
      });
    return { rows, notice: cut(data) };
  },
});

registerReport({
  id: 'attendance.exceptions',
  title: 'Attendance exceptions',
  note: 'One row for each day someone was absent, came late or missed the check-out. Your own days are not listed.',
  group: 'time',
  anyOf: [p['attendance.record.read']],
  wide: true,
  filters: [
    { key: 'from', label: 'From', type: 'date', initial: (today) => addDays(today, -6) },
    { key: 'to', label: 'To', type: 'date', initial: (today) => today },
    departmentFilter,
  ],
  columns: [
    { key: 'date', header: 'Date', type: 'date' },
    { key: 'code', header: 'Employee code', type: 'text' },
    { key: 'name', header: 'Name', type: 'text' },
    { key: 'department', header: 'Department', type: 'text' },
    { key: 'exception', header: 'What happened', type: 'text' },
    { key: 'lateMinutes', header: 'Minutes late', type: 'integer' },
  ],
  rows: async ({ s, filters }) => {
    const data = await grid(s, filters);
    const rows: Row[] = [];
    for (const person of data.people) {
      if (filters.department && person.departmentId !== filters.department) continue;
      for (const [date, cell] of Object.entries(person.cells)) {
        const what = [
          cell.status === 'absent' ? 'Absent' : null,
          cell.flags.includes('late') ? 'Late' : null,
          cell.flags.includes('missing_out') ? 'No check-out' : null,
        ].filter(Boolean);
        if (what.length === 0) continue;
        rows.push({
          date,
          code: person.employeeCode,
          name: person.fullName,
          department: person.department,
          exception: what.join(', '),
          lateMinutes: cell.flags.includes('late') ? cell.lateMinutes : null,
        });
      }
    }
    rows.sort(
      (a, b) =>
        String(b.date).localeCompare(String(a.date)) ||
        String(a.name).localeCompare(String(b.name)),
    );
    return { rows, notice: cut(data) };
  },
});
