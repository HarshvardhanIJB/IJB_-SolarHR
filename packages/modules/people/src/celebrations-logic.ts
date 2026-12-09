/*
 * Birthdays and anniversaries as pure date work. A birth year goes in and never comes out: only the
 * day and month of a birthday are returned.
 */

const parts = (iso: string) => iso.split('-').map(Number) as [number, number, number];
const utc = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export const daysBetween = (from: string, to: string): number =>
  Math.round((utc(...parts(to)) - utc(...parts(from))) / 86_400_000);

/** The next date on or after `today` with this month and day (29 February falls on the 28th). */
export function nextOccurrence(month: number, day: number, today: string): string {
  const [y] = parts(today);
  const on = (year: number) => {
    const d = Math.min(day, lastDay(year, month));
    return `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  return on(y) >= today ? on(y) : on(y + 1);
}

export function birthdayWithin(
  dateOfBirth: string,
  today: string,
  windowDays: number,
): { month: number; day: number; inDays: number } | null {
  const [, month, day] = parts(dateOfBirth);
  const inDays = daysBetween(today, nextOccurrence(month, day, today));
  return inDays <= windowDays ? { month, day, inDays } : null;
}

export function anniversaryWithin(
  joinedOn: string,
  today: string,
  windowDays: number,
): { on: string; years: number; inDays: number } | null {
  const [joinYear, month, day] = parts(joinedOn);
  const on = nextOccurrence(month, day, today);
  const years = parts(on)[0] - joinYear;
  const inDays = daysBetween(today, on);
  return years >= 1 && inDays <= windowDays ? { on, years, inDays } : null;
}
