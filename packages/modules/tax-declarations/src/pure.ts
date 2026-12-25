/*
 * Rules of the declaration that need no database: item keys, the month of a tax year, when only
 * verified amounts count and when the regime is locked. Safe for the browser. No statutory value:
 * heads, limits and months come from the pack as arguments.
 */

export const HOME_LOAN_ITEM = 'self_occupied_interest';
export const PREVIOUS_ITEM = 'previous_employer';

export const rentItemKey = (line: { from: string; to: string; city: string }): string =>
  `rent:${line.from}:${line.to}:${line.city}`;

export type ItemKind = 'head' | 'home_loan' | 'previous_employer' | 'rent';

export function itemKindOf(key: string): ItemKind {
  if (key === HOME_LOAN_ITEM) return 'home_loan';
  if (key === PREVIOUS_ITEM) return 'previous_employer';
  return key.startsWith('rent:') ? 'rent' : 'head';
}

const monthsOf = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

/** 1 for the first month of the tax year; 0 or less before it starts. */
export const monthOfTaxYear = (yearStart: string, date: string): number =>
  monthsOf(date) - monthsOf(yearStart) + 1;

/**
 * Whether a payment on `payDate` counts only verified amounts, for a cut-off given as a calendar
 * month (1–12) of the tax year. The same test the engine applies to `proofsRequiredFromMonth`.
 */
export function proofsOnlyOn(yearStart: string, payDate: string, fromMonth?: number): boolean {
  if (fromMonth === undefined) return false;
  const first = ((fromMonth - Number(yearStart.slice(5, 7)) + 12) % 12) + 1;
  return monthOfTaxYear(yearStart, payDate) >= first;
}

/**
 * The regime is locked for the year once the pack's month has passed and there is something to
 * change from: a regime already chosen, or tax already computed under the default. Payroll can
 * reopen it.
 */
export function regimeLocked(args: {
  monthOfYear: number;
  changeUntilMonth: number;
  hasChoice: boolean;
  taxDeducted: boolean;
  reopened: boolean;
}): boolean {
  if (args.reopened) return false;
  if (args.monthOfYear <= args.changeUntilMonth) return false;
  return args.hasChoice || args.taxDeducted;
}

/** A date plus days (calendar arithmetic on business dates). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export const between = (date: string, from: string, to: string): boolean =>
  date >= from && date <= to;

export const lastDayOfMonth = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Where an item's proof stands. */
export type ItemStatus = 'no_proof' | 'pending' | 'accepted' | 'rejected';

export function itemStatusOf(
  proofIds: readonly string[],
  decision: { outcome: 'accepted' | 'rejected'; proofIds: readonly string[] } | null,
): ItemStatus {
  // A proof the last decision has not seen waits to be looked at.
  if (proofIds.some((id) => !decision?.proofIds.includes(id))) return 'pending';
  if (!decision) return 'no_proof';
  return decision.outcome;
}
