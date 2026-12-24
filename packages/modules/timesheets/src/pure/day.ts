import { shiftSpan, type ShiftTimes } from '@solarhr/module-attendance/engine';

/*
 * What a day could hold. Available time comes from the roster's shift less its unpaid breaks, less
 * approved leave; a holiday, a weekly off, a day outside employment or a day with no shift holds
 * nothing. The same figure drives the week grid and utilisation, past and future alike.
 */

export interface LeavePortion {
  portion: 'full' | 'first_half' | 'second_half';
  label: string;
}

export interface DayFacts {
  date: string;
  /** False before the joining date and after the last working day. */
  employed: boolean;
  /** Paid working minutes of the shift in force; 0 without a shift. */
  shiftMinutes: number;
  weeklyOff: boolean;
  holiday: string | null;
  leave: LeavePortion | null;
}

export type DayKind =
  'working' | 'half_leave' | 'leave' | 'holiday' | 'weekly_off' | 'not_employed' | 'no_shift';

/** The paid minutes of a shift that starts on `date` (a night shift runs into the next day). */
export function shiftMinutes(
  date: string,
  shift: Pick<ShiftTimes, 'start' | 'end' | 'breaks'>,
  timeZone: string,
): number {
  const span = shiftSpan(date, shift, timeZone);
  const unpaid = shift.breaks
    .filter((b) => !b.paid)
    .reduce((sum, b) => sum + clockLength(b.start, b.end), 0);
  return Math.max(0, Math.round((span.endMs - span.startMs) / 60_000) - unpaid);
}

function clockLength(start: string, end: string): number {
  const at = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  return (at(end) - at(start) + 1440) % 1440;
}

export function dayKind(day: DayFacts): DayKind {
  if (!day.employed) return 'not_employed';
  if (day.holiday !== null) return 'holiday';
  if (day.weeklyOff) return 'weekly_off';
  if (day.leave?.portion === 'full') return 'leave';
  if (day.shiftMinutes <= 0) return 'no_shift';
  return day.leave ? 'half_leave' : 'working';
}

export function availableMinutes(day: DayFacts): number {
  switch (dayKind(day)) {
    case 'working':
      return day.shiftMinutes;
    case 'half_leave':
      return Math.floor(day.shiftMinutes / 2);
    default:
      return 0;
  }
}
