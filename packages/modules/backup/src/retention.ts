/*
 * Which backups to keep: the newest of each of the last N days, N weeks and N months, plus the newest
 * backup of all and the newest one a restore test passed on, so there is always something to restore.
 * Pure: the clock and the day of a run are arguments.
 */

export interface RetentionPolicy {
  keepDaily: number;
  keepWeekly: number;
  keepMonthly: number;
}

export interface RetentionCandidate {
  id: string;
  /** The organisation's calendar day of the run, `YYYY-MM-DD`. */
  day: string;
  startedAt: Date;
  /** True when a restore test passed on this backup. */
  restoreTested: boolean;
}

function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Monday-based week number counted from the epoch (1970-01-05 was a Monday). */
function weekNumber(day: string): number {
  return Math.floor((dayNumber(day) - 4) / 7);
}

function monthNumber(day: string): number {
  const [y, m] = day.split('-').map(Number) as [number, number];
  return y * 12 + (m - 1);
}

/** Ids to keep. Everything else in `runs` is for the pruner to remove. */
export function selectKeep(
  runs: readonly RetentionCandidate[],
  policy: RetentionPolicy,
): Set<string> {
  const newestFirst = [...runs].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  const keep = new Set<string>();
  const pick = (bucket: (r: RetentionCandidate) => number, count: number) => {
    const seen = new Set<number>();
    for (const run of newestFirst) {
      const key = bucket(run);
      if (seen.has(key)) continue;
      if (seen.size >= count) break;
      seen.add(key);
      keep.add(run.id);
    }
  };
  pick((r) => dayNumber(r.day), policy.keepDaily);
  pick((r) => weekNumber(r.day), policy.keepWeekly);
  pick((r) => monthNumber(r.day), policy.keepMonthly);
  if (newestFirst[0]) keep.add(newestFirst[0].id);
  const tested = newestFirst.find((r) => r.restoreTested);
  if (tested) keep.add(tested.id);
  return keep;
}
