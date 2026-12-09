/*
 * Who SHOULD claim a person's approved bonus-run row (reviews N5 and 3 of WP-37). It decides only
 * at the one claim point (`claims.ts`): once a row is claimed, the claim (a run person row or a
 * settlement) is what pays it, and nothing else may carry it.
 *
 * A settlement claims it when the person has a settlement for the same continuous service as the
 * row's employment that can still take new figures (any stage before paid; a draft takes it at its
 * next computation, a later stage after it is sent back or reopened). Otherwise payroll claims it:
 * the regular run of the bonus pay month, a supplementary run of that month for someone left out
 * of the regular run, or a supplementary run to which the person is added for one-off payments. A
 * rehire after a gap is a new service, and a paid settlement can take nothing more.
 */

export interface PayerSettlement {
  id: string;
  /** Employment rows of the settlement's continuous service (at least its own employment). */
  chain: readonly string[];
  lastWorkingDay: string;
  /** Its stage; cancelled settlements are never passed. */
  status: string;
}

export interface BonusRowRef {
  /** The employment the bonus row was computed for; null when the person had none at year end. */
  employmentId: string | null;
}

const latest = (list: readonly PayerSettlement[]) =>
  [...list].sort((a, b) => b.lastWorkingDay.localeCompare(a.lastWorkingDay))[0]!;

/** The settlement that should claim a bonus row, or null when payroll should. */
export function bonusPayer(
  row: BonusRowRef,
  settlements: readonly PayerSettlement[],
): string | null {
  const open = settlements.filter((s) => s.status !== 'paid' && s.status !== 'cancelled');
  if (row.employmentId) {
    const own = open.filter((s) => s.chain.includes(row.employmentId!));
    return own.length === 0 ? null : latest(own).id;
  }
  // No employment at year end: the person left; their latest open settlement takes it.
  return open.length === 0 ? null : latest(open).id;
}
