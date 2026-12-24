/*
 * The totals of the statutory muster for one person: what each day's status adds to each column.
 * Pure. Unpaid leave is not payable, however the day it was taken on came out (on leave, or worked
 * for the other half).
 */

export interface CountedDay {
  date: string;
  status: string;
}

export interface TakenLeave {
  date: string;
  paid: boolean;
  milliDays: number;
}

export function attendanceCounts(days: readonly CountedDay[], leave: readonly TakenLeave[]) {
  const counts = { present: 0, absent: 0, leave: 0, holiday: 0, weekly_off: 0 };
  for (const day of days) {
    if (['present', 'work_from_home', 'on_duty'].includes(day.status)) counts.present += 1;
    else if (day.status === 'half_day') {
      counts.present += 0.5;
      counts.absent += 0.5;
    } else if (day.status === 'absent') counts.absent += 1;
    else if (day.status === 'on_leave') counts.leave += 1;
    else if (day.status === 'holiday') counts.holiday += 1;
    else if (day.status === 'weekly_off') counts.weekly_off += 1;
  }
  const dates = new Set(days.map((d) => d.date));
  const unpaid = leave
    .filter((l) => !l.paid && dates.has(l.date))
    .reduce((sum, l) => sum + l.milliDays / 1000, 0);
  return {
    ...counts,
    payable: Math.max(
      0,
      counts.present + counts.leave + counts.holiday + counts.weekly_off - unpaid,
    ),
  };
}
