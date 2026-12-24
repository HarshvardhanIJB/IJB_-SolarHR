import { addDays } from './dates';

/*
 * The leave year: twelve months from the company's chosen first month. The month can change from a
 * date; the year before the change then ends early. Month 1 with no change is the calendar year.
 */

export interface LeaveYear {
  from: string;
  to: string;
}

/** A first month in force from a date (the first day of that month). */
export interface YearStart {
  from: string;
  month: number;
}

/** One month for all time, or the changes made to it. */
export type YearStarts = number | readonly YearStart[];

const firstOf = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}-01`;

function twelveMonths(date: string, month: number): LeaveYear {
  const year = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= month ? year : year - 1;
  return { from: firstOf(start, month), to: addDays(firstOf(start + 1, month), -1) };
}

export function leaveYearOf(date: string, starts: YearStarts): LeaveYear {
  if (typeof starts === 'number') return twelveMonths(date, starts);
  const changes = [...starts].sort((a, b) => a.from.localeCompare(b.from));
  const index = changes.filter((c) => c.from <= date).length - 1;
  const current = changes[index];
  const year = twelveMonths(date, current?.month ?? 1);
  const next = changes[index + 1];
  return {
    from: current && current.from > year.from ? current.from : year.from,
    to: next && next.from <= year.to ? addDays(next.from, -1) : year.to,
  };
}

/** The leave year that ended the day before the one containing `date`. */
export function previousLeaveYear(date: string, starts: YearStarts): LeaveYear {
  return leaveYearOf(addDays(leaveYearOf(date, starts).from, -1), starts);
}
