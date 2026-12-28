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
