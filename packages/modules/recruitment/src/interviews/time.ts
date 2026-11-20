/*
 * Time zone arithmetic for interviews. A person picks a date and a time on the wall clock of the
 * organisation; the database stores the instant. No library: `Intl` knows the zone rules.
 * Pure: the browser imports this file.
 */

const parts = (utcMs: number, timeZone: string) => {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const out: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out as {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
  };
};

/** Milliseconds the zone is ahead of UTC at that instant. */
export function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const p = parts(Math.floor(utcMs / 1000) * 1000, timeZone);
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(utcMs / 1000) * 1000
  );
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The instant at which the wall clock of `timeZone` shows `date` and `time`. Null for impossible input. */
export function zonedToUtc(date: string, time: string, timeZone: string): Date | null {
  if (!DATE_RE.test(date) || !TIME_RE.test(time)) return null;
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(naive).getUTCMonth() !== mo - 1) return null;
  let guess = naive - zoneOffsetMs(naive, timeZone);
  // Around a clock change the first guess can be an hour off: settle on the second.
  guess = naive - zoneOffsetMs(guess, timeZone);
  return new Date(guess);
}

/** `YYYY-MM-DD` and `HH:mm` on the wall clock of the zone. */
export function utcToZoned(at: Date, timeZone: string): { date: string; time: string } {
  const p = parts(at.getTime(), timeZone);
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${p.year}-${two(p.month)}-${two(p.day)}`,
    time: `${two(p.hour)}:${two(p.minute)}`,
  };
}

export function addMinutes(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * 60_000);
}

/** `Fri 20 Nov 2026, 10:30 am IST` for messages and invites (English at launch). */
export function describeInstant(
  at: Date,
  timeZone: string,
): { date: string; time: string; zone: string } {
  const date = new Intl.DateTimeFormat('en-IN', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(at);
  const time = new Intl.DateTimeFormat('en-IN', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(at);
  const zone =
    new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  return { date, time, zone };
}
