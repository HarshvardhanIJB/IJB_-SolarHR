import { addDays, monthEnd } from './dates';

/*
 * When a scheduled report runs next (WP-61a). A schedule says a time of day in the organisation's
 * own zone; the instant is worked out here. Pure: the clock is passed in.
 */

export const FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export interface Recurrence {
  frequency: Frequency;
  /** HH:MM in the organisation's time zone. */
  at: string;
  /** 1 is Monday; for a weekly schedule. */
  weekDay?: number | null;
  /** 1 to 31, for a monthly one; a shorter month runs it on its last day. */
  monthDay?: number | null;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The wall clock of a zone at an instant, read as if it were UTC (milliseconds). */
function wallClock(ms: number, timeZone: string): number {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  const p: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}

/** The instant at which the zone's clock shows `at` on `date`. */
export function zonedInstant(date: string, at: string, timeZone: string): Date {
  const guess = Date.parse(`${date}T${at}:00Z`);
  const offset = (ms: number) => wallClock(ms, timeZone) - Math.floor(ms / 1000) * 1000;
  return new Date(guess - offset(guess - offset(guess)));
}

const weekDayOf = (date: string): number =>
  ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

function fallsOn(rule: Recurrence, date: string): boolean {
  if (rule.frequency === 'daily') return true;
  if (rule.frequency === 'weekly') return weekDayOf(date) === rule.weekDay;
  const last = Number(monthEnd(date).slice(8, 10));
  return Number(date.slice(8, 10)) === Math.min(rule.monthDay ?? 1, last);
}

/** The first run strictly after `after`. */
export function nextRun(rule: Recurrence, timeZone: string, after: Date): Date {
  // Start a day early: the zone's date may already be a day ahead of or behind the instant's.
  let date = addDays(new Date(wallClock(after.getTime(), timeZone)).toISOString().slice(0, 10), -1);
  for (let i = 0; i < 70; i++) {
    if (fallsOn(rule, date)) {
      const run = zonedInstant(date, rule.at, timeZone);
      if (run > after) return run;
    }
    date = addDays(date, 1);
  }
  throw new Error('No run within ten weeks: the schedule is not valid');
}

/**
 * The slots that have come due: `first`, and every later one up to `now`, oldest first. After a long
 * stop only the latest is run and the others are recorded as missed; at most `keep` of the latest
 * are returned, and `earlier` counts those before them.
 */
export function dueSlots(
  rule: Recurrence,
  timeZone: string,
  first: Date,
  now: Date,
  keep = 13,
): { slots: Date[]; earlier: number } {
  const slots = [first];
  let earlier = 0;
  let last = first;
  for (let i = 0; i < 2000; i++) {
    last = nextRun(rule, timeZone, last);
    if (last > now) break;
    slots.push(last);
    if (slots.length > keep) {
      slots.shift();
      earlier += 1;
    }
  }
  return { slots, earlier };
}
