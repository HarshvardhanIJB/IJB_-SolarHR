/*
 * The reporting tree a move would leave behind, checked before anything is written: a team that
 * "follows" a person who is to report to one of that team would close a circle.
 */

export interface PlannedLines {
  /** Each seat's manager seat today. */
  current: ReadonlyMap<string, string | null>;
  /** The seat the person will hold and whom it will report to. */
  target: { positionId: string; reportsToPositionId: string | null };
  /** Seats whose manager changes with the move (the new manager's own seat keeps its line). */
  team: readonly string[];
  teamToPositionId: string | null;
}

export function wouldLoop(plan: PlannedLines): boolean {
  const parents = new Map(plan.current);
  parents.set(plan.target.positionId, plan.target.reportsToPositionId);
  const changed = [plan.target.positionId];
  if (plan.teamToPositionId) {
    for (const seat of plan.team) {
      if (seat === plan.teamToPositionId) continue;
      parents.set(seat, plan.teamToPositionId);
      changed.push(seat);
    }
  }
  return changed.some((start) => {
    const seen = new Set<string>();
    for (let at: string | null = start; at; at = parents.get(at) ?? null) {
      if (seen.has(at)) return true;
      seen.add(at);
    }
    return false;
  });
}
