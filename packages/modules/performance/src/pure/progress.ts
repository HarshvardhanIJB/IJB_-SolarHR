/*
 * Goal arithmetic. Values are whole units as bigint (paise for amounts): never a float. Progress is
 * a whole percent between 0 and 100, rounded down, from where the goal started to where it must end;
 * a goal may go down (target below start) as well as up.
 */
export function progressPercent(start: bigint, target: bigint, current: bigint): number {
  const span = target - start;
  if (span === 0n) return 0;
  const done = current - start;
  // Same sign as the span means moving the right way.
  if ((span > 0n && done <= 0n) || (span < 0n && done >= 0n)) return 0;
  const pct = (done * 100n) / span;
  if (pct < 0n) return 0;
  if (pct > 100n) return 100;
  return Number(pct);
}

/** Whole-percent weights of a person's goals: how much is left to give out (never below 0). */
export function weightLeft(weights: readonly number[]): number {
  return Math.max(0, 100 - weights.reduce((sum, w) => sum + w, 0));
}

/** The weighted progress (whole percent) of a set of goals; goals with no weight left out count nothing. */
export function weightedProgress(
  goals: readonly { weight: number; progressPct: number }[],
): number {
  const total = goals.reduce((sum, g) => sum + g.weight, 0);
  if (total === 0) return 0;
  const done = goals.reduce((sum, g) => sum + g.weight * g.progressPct, 0);
  return Math.floor(done / total);
}

/** Text digits to a bigint, or null when it is not a whole number (sign allowed). */
export function parseWhole(text: string): bigint | null {
  const t = text.trim();
  if (!/^-?\d{1,15}$/.test(t)) return null;
  return BigInt(t);
}
