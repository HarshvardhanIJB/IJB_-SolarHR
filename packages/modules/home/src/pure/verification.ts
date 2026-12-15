/*
 * Which verification the Team page shows. A viewer may lead teams in more than one legal entity,
 * each with its own open period; the page has one card, so it shows the one that needs the viewer
 * soonest. (The home lists each entity's period as its own row, so none is hidden from the person.)
 */

export interface VerifyCandidate {
  periodId: string;
  legalEntityId: string;
  from: string;
  to: string;
  cutOffDate: string;
  status: string;
  /** The viewer's own level of that period. */
  group: { confirmed: number; stale: number; unconfirmed: number; total: number };
  /** Why the viewer cannot confirm yet, or null when they can. */
  blocked: string | null;
}

const hasWork = (c: VerifyCandidate): boolean => c.group.unconfirmed + c.group.stale > 0;

/**
 * The candidate with people still to confirm and the earliest cut-off; when nobody has work left,
 * the most recent period. Equal candidates keep the order they were given in.
 */
export function pickVerification<T extends VerifyCandidate>(list: readonly T[]): T | null {
  const ranked = [...list].sort(
    (a, b) =>
      Number(hasWork(b)) - Number(hasWork(a)) ||
      (hasWork(a) && hasWork(b) ? a.cutOffDate.localeCompare(b.cutOffDate) : 0) ||
      b.from.localeCompare(a.from),
  );
  return ranked[0] ?? null;
}
