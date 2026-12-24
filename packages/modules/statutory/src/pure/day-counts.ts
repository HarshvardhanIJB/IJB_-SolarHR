/*
 * The day columns of the statutory muster for one person: what each day's status adds to each.
 * Pure. Paid days are not worked out here: they are period close's figure, the one payroll paid.
 */

export interface CountedDay {
  status: string;
}

export function attendanceCounts(days: readonly CountedDay[]) {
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
  return counts;
}
