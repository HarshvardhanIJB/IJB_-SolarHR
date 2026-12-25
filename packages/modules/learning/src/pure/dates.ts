/** Calendar arithmetic on `YYYY-MM-DD` strings (no time zones: the caller gives the organisation's date). */

const DAY = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  return iso(at(date) + days * DAY);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((at(to) - at(from)) / DAY);
}

/** The same day some months later; the month's last day when it has none (31 January + 1 = 28/29 February). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return iso(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)));
}

/**
 * The instant a wall-clock time (`YYYY-MM-DDTHH:mm`) means in a time zone. A time the zone skips
 * (a daylight-saving jump) is read with the offset in force just before it.
 */
export function instantInZone(local: string, timezone: string): Date {
  const wall = Date.parse(`${local}:00Z`);
  const offset = (instant: number) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(instant));
    const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return Date.parse(`${v.year}-${v.month}-${v.day}T${v.hour}:${v.minute}:${v.second}Z`) - instant;
  };
  return new Date(wall - offset(wall - offset(wall)));
}
