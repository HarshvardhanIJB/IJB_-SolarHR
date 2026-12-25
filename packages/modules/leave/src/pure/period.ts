/*
 * A statement of one balance over a period: what it opened with, what came in and went out, and what
 * it closed with. Opening + credited - taken - lapsed - encashed + adjusted = closing, always.
 */

export type StatementColumn = 'opening' | 'credited' | 'taken' | 'lapsed' | 'encashed' | 'adjusted';

export interface StatementEntry {
  date: string;
  /** Signed thousandths of a day, as the balance moves. */
  milli: number;
  column: StatementColumn;
}

export interface Statement {
  openingMilli: number;
  creditedMilli: number;
  takenMilli: number;
  lapsedMilli: number;
  encashedMilli: number;
  /** Manual changes, signed. */
  adjustedMilli: number;
  closingMilli: number;
}

export function periodStatement(
  entries: readonly StatementEntry[],
  from: string,
  to: string,
): Statement {
  const sums: Record<StatementColumn, number> = {
    opening: 0,
    credited: 0,
    taken: 0,
    lapsed: 0,
    encashed: 0,
    adjusted: 0,
  };
  for (const entry of entries) {
    if (entry.date > to) continue;
    sums[entry.date < from ? 'opening' : entry.column] += entry.milli;
  }
  // `0 - x` so that nothing taken reads 0, never -0.
  return {
    openingMilli: sums.opening,
    creditedMilli: sums.credited,
    takenMilli: 0 - sums.taken,
    lapsedMilli: 0 - sums.lapsed,
    encashedMilli: 0 - sums.encashed,
    adjustedMilli: sums.adjusted,
    closingMilli:
      sums.opening + sums.credited + sums.taken + sums.lapsed + sums.encashed + sums.adjusted,
  };
}
