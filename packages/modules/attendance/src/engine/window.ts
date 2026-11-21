import { MS_PER_DAY, MS_PER_MINUTE, addDays, dayStartMs, parseClock, zonedMs } from './time';
import type { ShiftTimes } from './types';

/** Start and end instants of a shift on the date it starts. A shift ending at or before its start ends the next day. */
export function shiftSpan(
  date: string,
  shift: Pick<ShiftTimes, 'start' | 'end'>,
  timeZone: string,
): { startMs: number; endMs: number; crossesMidnight: boolean } {
  const startMs = zonedMs(date, shift.start, timeZone);
  const crossesMidnight = parseClock(shift.end) <= parseClock(shift.start);
  const endMs = zonedMs(crossesMidnight ? addDays(date, 1) : date, shift.end, timeZone);
  return { startMs, endMs, crossesMidnight };
}

/**
 * The span of instants whose punches belong to `date`. Punches between two shifts go to the day
 * whose shift is nearer in time: the boundary is the midpoint between one shift's end and the next
 * shift's start. A shift that crosses midnight therefore owns the punches after midnight (the day
 * it starts), and the next day's window begins after it. Without a shift the day is the calendar day.
 */
export function dayWindow(input: {
  date: string;
  timeZone: string;
  shift: Pick<ShiftTimes, 'start' | 'end'> | null;
  previousShift: Pick<ShiftTimes, 'start' | 'end'> | null;
  nextShift: Pick<ShiftTimes, 'start' | 'end'> | null;
}): { from: string; to: string } {
  const { date, timeZone, shift, previousShift, nextShift } = input;
  if (!shift) {
    return {
      from: new Date(dayStartMs(date, timeZone)).toISOString(),
      to: new Date(dayStartMs(addDays(date, 1), timeZone)).toISOString(),
    };
  }
  const today = shiftSpan(date, shift, timeZone);
  const before = previousShift ? shiftSpan(addDays(date, -1), previousShift, timeZone) : null;
  const after = nextShift ? shiftSpan(addDays(date, 1), nextShift, timeZone) : null;
  const fromMs = before
    ? Math.floor((before.endMs + today.startMs) / 2)
    : today.startMs - (MS_PER_DAY - (today.endMs - today.startMs)) / 2;
  const toMs = after
    ? Math.ceil((today.endMs + after.startMs) / 2)
    : today.endMs + (MS_PER_DAY - (today.endMs - today.startMs)) / 2;
  // Whole minutes keep window edges easy to read in explanations.
  const floorMinute = (ms: number) => Math.floor(ms / MS_PER_MINUTE) * MS_PER_MINUTE;
  return {
    from: new Date(floorMinute(fromMs)).toISOString(),
    to: new Date(floorMinute(toMs)).toISOString(),
  };
}
