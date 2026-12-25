/*
 * Absent without leave or contact for so many working days in a row. Days off and holidays neither
 * count nor break a run; any other day that is not an absence does.
 */

export type DayMark = 'absent' | 'off' | 'other';

export interface AbsenceSpell {
  from: string;
  to: string;
  workingDays: number;
}

/** `days` in date order, one per calendar date; returns the runs of at least `threshold` working days. */
export function absenceSpells(
  days: readonly { date: string; mark: DayMark }[],
  threshold: number,
): AbsenceSpell[] {
  if (threshold <= 0) return [];
  const out: AbsenceSpell[] = [];
  let run: AbsenceSpell | null = null;
  const close = () => {
    if (run && run.workingDays >= threshold) out.push(run);
    run = null;
  };
  for (const { date, mark } of days) {
    if (mark === 'off') continue;
    if (mark === 'other') {
      close();
      continue;
    }
    run = run
      ? { from: run.from, to: date, workingDays: run.workingDays + 1 }
      : { from: date, to: date, workingDays: 1 };
  }
  close();
  return out;
}
