/* Calendar dates as ISO text (YYYY-MM-DD), counted in UTC so no time zone can move a day. */

const DAY = 86_400_000;
const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

export const isIsoDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(ms(value)) &&
  new Date(ms(value)).toISOString().slice(0, 10) === value;

export const addDays = (iso: string, days: number): string =>
  new Date(ms(iso) + days * DAY).toISOString().slice(0, 10);

/** Days from `from` to `to`, both counted (0 when `to` is before `from`). */
export const daysInclusive = (from: string, to: string): number =>
  to < from ? 0 : Math.round((ms(to) - ms(from)) / DAY) + 1;

/** The last day of the month a date falls in. */
export const monthEnd = (iso: string): string => {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** The date a person born on `birth` reaches `years` of age (29 Feb → 28 Feb in a common year). */
export const birthdayAt = (birth: string, years: number): string => {
  const [y, m, d] = birth.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  return new Date(Date.UTC(y + years, m - 1, Math.min(d, last))).toISOString().slice(0, 10);
};
