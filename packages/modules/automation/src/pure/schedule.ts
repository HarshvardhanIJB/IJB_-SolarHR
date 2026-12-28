/*
 * Time in the organisation's own zone, as plain "YYYY-MM-DDTHH:MM" strings that sort like the
 * instants they name. Never a UTC slice.
 */

export function localStamp(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A date as a notification says it, "30 Sep ’27": no run of four digits. The notification guard
 * reads four digits near "code", "PIN" or "verification" as a one-time code, so a year written in
 * full would block "Police verification ends 2027-09-30". Anything else is returned unchanged.
 */
export function spokenDate(value: string): string {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!found) return value;
  return `${Number(found[3])} ${MONTHS[Number(found[2]) - 1]} ’${found[1]!.slice(2)}`;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysFrom(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** 1 is Monday. */
export function weekdayOf(date: string): number {
  return ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

export interface ScheduleParams {
  every: 'day' | 'week' | 'month';
  time: string;
  weekday?: number | undefined;
  dayOfMonth?: number | undefined;
}

/**
 * The latest slot at or before `now` (a local stamp). After downtime only this one runs: the slots
 * in between are not made up.
 */
export function latestSlot(params: ScheduleParams, now: string): string {
  const today = now.slice(0, 10);
  const passed = now.slice(11) >= params.time;
  let date: string;
  if (params.every === 'day') {
    date = passed ? today : addDays(today, -1);
  } else if (params.every === 'week') {
    const back = (weekdayOf(today) - (params.weekday ?? 1) + 7) % 7;
    date = addDays(today, -back);
    if (date === today && !passed) date = addDays(date, -7);
  } else {
    const day = String(params.dayOfMonth ?? 1).padStart(2, '0');
    date = `${today.slice(0, 7)}-${day}`;
    if (date > today || (date === today && !passed)) {
      const previous = addDays(`${today.slice(0, 7)}-01`, -1);
      date = `${previous.slice(0, 7)}-${day}`;
    }
  }
  return `${date}T${params.time}`;
}

export interface Missed {
  from: string;
  to: string;
  /** For a schedule: how many slots passed without a run. */
  count?: number;
}

/**
 * The slots after `since` and before the latest one: passed while the rule was not checked, and
 * not made up. Both are local stamps.
 */
export function missedSlots(params: ScheduleParams, since: string, now: string): Missed | null {
  let cursor = latestSlot(params, now);
  const missed: string[] = [];
  while (missed.length < 1000) {
    const before = new Date(Date.parse(`${cursor}:00Z`) - 60_000).toISOString().slice(0, 16);
    const previous = latestSlot(params, before);
    if (previous <= since) break;
    missed.push(previous);
    cursor = previous;
  }
  if (missed.length === 0) return null;
  return {
    from: missed[missed.length - 1]!.slice(0, 10),
    to: missed[0]!.slice(0, 10),
    count: missed.length,
  };
}

/**
 * The days whose firings may be gone: the rule was last checked on `since`, and a firing stays
 * findable for `keeps` days after its own. Dates, not instants.
 */
export function missedDays(keeps: number, since: string, today: string): Missed | null {
  const from = addDays(since, 1);
  const to = addDays(today, -(keeps + 1));
  return from <= to ? { from, to } : null;
}
