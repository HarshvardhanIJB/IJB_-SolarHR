import { registerDataset, type DataRow } from '@solarhr/module-reports/datasets';
import { MAX_RANGE_DAYS } from './constants';
import { attendancePermissions as p } from './permissions';
import { teamGrid } from './records';

/*
 * Attendance days as a report builder dataset (WP-61a), read through the team view's own read, so
 * the two agree. Like that view it leaves the viewer's own days out.
 */

const words = (value: string) => {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
const yes = (value: boolean) => (value ? 'Yes' : 'No');

registerDataset({
  id: 'attendance_days',
  title: 'Attendance days',
  note: 'One row for each day in the period for each person in service today. Those who have since left are not listed, nor are your own days.',
  group: 'time',
  anyOf: [p['attendance.record.read']],
  period: { label: 'Days', maxDays: MAX_RANGE_DAYS },
  fields: [
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'code', label: 'Employee code', type: 'text' },
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'department', label: 'Department', type: 'choice' },
    { key: 'grade', label: 'Grade', type: 'choice', initial: false },
    { key: 'status', label: 'Day status', type: 'choice' },
    { key: 'late', label: 'Came late', type: 'choice' },
    { key: 'lateMinutes', label: 'Minutes late', type: 'integer', initial: false },
    { key: 'missedOut', label: 'Missed check-out', type: 'choice', initial: false },
    { key: 'hours', label: 'Hours worked', type: 'decimal' },
  ],
  load: async ({ s, today, period, limit, check }) => {
    const data = await teamGrid(s, { from: period!.from, to: period!.to });
    check();
    const rows: DataRow[] = [];
    for (const person of data.people) {
      for (const [date, cell] of Object.entries(person.cells)) {
        const late = cell.flags.includes('late');
        rows.push({
          date,
          code: person.employeeCode,
          name: person.fullName,
          department: person.department,
          grade: person.grade,
          status: words(cell.status),
          late: yes(late),
          lateMinutes: late ? cell.lateMinutes : null,
          missedOut: yes(cell.flags.includes('missing_out')),
          hours: Math.round((cell.workedMinutes / 60) * 100) / 100,
        });
      }
    }
    rows.sort(
      (a, b) =>
        String(b.date).localeCompare(String(a.date)) ||
        String(a.name).localeCompare(String(b.name)),
    );
    // The team view reads this many day records at most.
    return {
      rows: rows.slice(0, limit),
      truncated: rows.length > limit || data.people.length * data.days.length >= 100_000,
      // The team view reads who is in service now, whatever days are asked for.
      notes: period!.from < today ? ['People who have left since these days are not listed.'] : [],
    };
  },
});
