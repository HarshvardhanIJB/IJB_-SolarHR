import { monthEnd } from './dates';
import type { DeadlineState } from './states';

/** The next free recovery code on a settlement (codes stay unique when earlier ones were removed). */
export function nextRecoveryCode(existing: readonly string[]): string {
  const used = existing
    .map((c) => /^r(\d+)$/.exec(c)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
  return `r${used.length ? Math.max(...used) + 1 : 1}`;
}

/** Tracker order: open ones by nearest pay-by date (none last), then the newest first. */
export function trackerOrder<
  T extends { dueOn: string | null; openedAt: string; deadline: DeadlineState },
>(rows: readonly T[]): T[] {
  const open = (r: T) => (['paid_on_time', 'paid_late', 'none'].includes(r.deadline) ? 1 : 0);
  return [...rows].sort(
    (a, b) =>
      open(a) - open(b) ||
      (a.dueOn ?? '9999-12-31').localeCompare(b.dueOn ?? '9999-12-31') ||
      b.openedAt.localeCompare(a.openedAt),
  );
}

/** A bonus run is paid when every person it pays (not excluded, not settled elsewhere) has been paid. */
export function bonusRunSettled(
  people: readonly { outcome: string; settledElsewhere: boolean; paid: boolean }[],
): boolean {
  return people.every((p) => p.outcome === 'excluded' || p.settledElsewhere || p.paid);
}

/** The chosen pay month ends after the statutory pay-by date (the regular run pays on or by its last day). */
export function payMonthLate(payMonth: string, dueOn: string | null): boolean {
  return dueOn !== null && monthEnd(payMonth) > dueOn;
}

/** The preparer's queue: drafts, never the caller's own settlement. */
export function prepareQueue<T extends { status: string; mine: boolean }>(rows: readonly T[]): T[] {
  return rows.filter((r) => r.status === 'draft' && !r.mine);
}

/** Exact rupee text from paise ("1234.56"), for files: money never passes through a float. */
export function exactRupees(paise: string | bigint | null): string {
  const p = BigInt(paise ?? '0');
  const neg = p < 0n;
  const a = neg ? -p : p;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

/**
 * A total shown without a reveal must not be one person's figure: a sum over exactly one person
 * (the filter, the scope or the run has only one) is masked until a reason is given. Zero people
 * give nothing away, and two or more give an aggregate.
 */
export function aggregateShown(
  value: bigint,
  contributors: number,
  revealed: boolean,
): string | null {
  return revealed || contributors !== 1 ? value.toString() : null;
}

/**
 * The months a bonus run was computed from, in a fixed order for its fingerprint: the database
 * returns one run's people in no particular order, and the fingerprint must not change with it
 * (it did, and the run showed as stale at random).
 */
export function fingerprintMonths(
  months: readonly {
    personId: string;
    periodFrom: string;
    runIds: readonly string[];
    /** Versions of figures brought in for the month: a correction changes the fingerprint too. */
    openingVersionIds?: readonly string[];
  }[],
): [string, string, string[]][] {
  return months
    .map((m): [string, string, string[]] => [
      m.personId,
      m.periodFrom,
      [...m.runIds, ...(m.openingVersionIds ?? [])].sort(),
    ])
    .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
}
