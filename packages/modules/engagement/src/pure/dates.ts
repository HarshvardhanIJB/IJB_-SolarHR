/* Calendar arithmetic on `YYYY-MM-DD` dates. Pure. */

export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Same day of a later month, held to that month's last day. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

export type Repeats = 'none' | 'weekly' | 'fortnightly' | 'monthly' | 'quarterly';

/** When run number `occurrence + 1` opens, counted from the first run so month ends do not drift. */
export function nextOpening(first: string, repeats: Repeats, occurrence: number): string | null {
  switch (repeats) {
    case 'none':
      return null;
    case 'weekly':
      return addDays(first, 7 * occurrence);
    case 'fortnightly':
      return addDays(first, 14 * occurrence);
    case 'monthly':
      return addMonths(first, occurrence);
    case 'quarterly':
      return addMonths(first, 3 * occurrence);
  }
}
