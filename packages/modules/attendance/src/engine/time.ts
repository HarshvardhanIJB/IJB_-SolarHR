/*
 * Pure date and time helpers for the day engine. No clock access: every function takes the instant
 * or date it works on. Time zones come from Intl (the tz database), so the engine is correct for
 * any IANA zone, but the result never depends on the machine's own zone.
 */

const MINUTE = 60_000;
export const MS_PER_MINUTE = MINUTE;
export const MS_PER_DAY = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

function partsOf(ms: number, timeZone: string) {
  const out: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return out as {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
  };
}

/** Offset of the zone from UTC at an instant, in milliseconds (positive east of Greenwich). */
export function zoneOffsetMs(ms: number, timeZone: string): number {
  const p = partsOf(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

export function parseDate(date: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`Not a YYYY-MM-DD date: ${date}`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export function parseClock(hhmm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) throw new RangeError(`Not an HH:MM time: ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** The instant at which the wall clock of `timeZone` shows `hhmm` on `date`. */
export function zonedMs(date: string, hhmm: string, timeZone: string): number {
  const { year, month, day } = parseDate(date);
  const minutes = parseClock(hhmm);
  const guess = Date.UTC(year, month - 1, day, 0, minutes);
  let t = guess - zoneOffsetMs(guess, timeZone);
  t = guess - zoneOffsetMs(t, timeZone);
  return t;
}

/** Midnight at the start of `date` in the zone. */
export const dayStartMs = (date: string, timeZone: string): number =>
  zonedMs(date, '00:00', timeZone);

/** The calendar date (YYYY-MM-DD) of an instant in the zone. */
export function localDateOf(ms: number, timeZone: string): string {
  const p = partsOf(ms, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Minutes since local midnight of an instant. */
export function localMinuteOfDay(ms: number, timeZone: string): number {
  const p = partsOf(ms, timeZone);
  return p.hour * 60 + p.minute;
}

export function addDays(date: string, days: number): string {
  const { year, month, day } = parseDate(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  const { year, month, day } = parseDate(date);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Which occurrence of its weekday the date is within its month: 1 for the first Monday, 2 for the second… */
export function occurrenceInMonth(date: string): number {
  return Math.ceil(parseDate(date).day / 7);
}

/** Every date from `from` to `to` inclusive. */
export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export const minutesBetween = (fromMs: number, toMs: number): number =>
  Math.floor((toMs - fromMs) / MINUTE);

export const iso = (ms: number): string => new Date(ms).toISOString();
