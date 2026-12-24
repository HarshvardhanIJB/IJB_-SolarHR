import { addDays } from './dates';

/* The leave year: twelve months from the company's chosen first month. Month 1 is the calendar year. */

export interface LeaveYear {
  from: string;
  to: string;
}

const firstOf = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}-01`;

export function leaveYearOf(date: string, startMonth: number): LeaveYear {
  const year = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= startMonth ? year : year - 1;
  return { from: firstOf(start, startMonth), to: addDays(firstOf(start + 1, startMonth), -1) };
}

/** The leave year that ended the day before the one containing `date`. */
export function previousLeaveYear(date: string, startMonth: number): LeaveYear {
  return leaveYearOf(addDays(leaveYearOf(date, startMonth).from, -1), startMonth);
}
