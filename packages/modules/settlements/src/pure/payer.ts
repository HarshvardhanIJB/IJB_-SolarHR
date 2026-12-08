/*
 * Who pays a person's approved bonus-run row (review N5): one rule, used by the settlement when it
 * gathers its facts, by the payroll `bonus` source when a run computes, and by the lock hook that
 * refuses a run paying a row a settlement pays. The settlement pays it when the person has a
 * settlement (in any stage but cancelled) for the same continuous service as the row's employment;
 * otherwise payroll pays it with the regular run of the bonus pay month (or, for someone left out
 * of that run, a supplementary run of the month). A rehire after a gap is a new service: an old
 * settlement never pays the new employment's bonus.
 */

export interface PayerSettlement {
  id: string;
  /** Employment rows of the settlement's continuous service (at least its own employment). */
  chain: readonly string[];
  lastWorkingDay: string;
}

export interface BonusRowRef {
  /** The employment the bonus row was computed for; null when the person had none at year end. */
  employmentId: string | null;
}

/** The settlement that pays a bonus row, or null when payroll pays it. */
export function bonusPayer(
  row: BonusRowRef,
  settlements: readonly PayerSettlement[],
): string | null {
  if (row.employmentId) {
    const own = settlements.filter((s) => s.chain.includes(row.employmentId!));
    if (own.length === 0) return null;
    return [...own].sort((a, b) => b.lastWorkingDay.localeCompare(a.lastWorkingDay))[0]!.id;
  }
  // No employment at year end: the person left; their latest settlement pays it.
  if (settlements.length === 0) return null;
  return [...settlements].sort((a, b) => b.lastWorkingDay.localeCompare(a.lastWorkingDay))[0]!.id;
}
