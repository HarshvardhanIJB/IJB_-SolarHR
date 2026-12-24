import { describe, expect, it } from 'vitest';
import { attendanceCounts } from './day-counts';

const day = (date: string, status: string) => ({ date, status });

describe('statutory muster totals', () => {
  const days = [
    day('2026-10-01', 'present'),
    day('2026-10-02', 'holiday'),
    day('2026-10-03', 'weekly_off'),
    day('2026-10-05', 'on_leave'),
    day('2026-10-06', 'on_leave'),
    day('2026-10-07', 'present'),
    day('2026-10-08', 'half_day'),
    day('2026-10-09', 'absent'),
  ];

  it('does not count unpaid leave as payable, and still counts paid leave', () => {
    const counts = attendanceCounts(days, [
      { date: '2026-10-05', paid: true, milliDays: 1000 },
      { date: '2026-10-06', paid: false, milliDays: 1000 },
      // A half day of unpaid leave, the other half worked: the day reads present.
      { date: '2026-10-07', paid: false, milliDays: 500 },
      // Outside the days counted: nothing to take away.
      { date: '2026-11-02', paid: false, milliDays: 1000 },
    ]);
    expect(counts).toEqual({
      present: 2.5,
      absent: 1.5,
      leave: 2,
      holiday: 1,
      weekly_off: 1,
      payable: 5,
    });
  });

  it('counts paid leave, holidays and weekly offs as payable with no unpaid leave', () => {
    expect(attendanceCounts(days, []).payable).toBe(6.5);
  });
});
