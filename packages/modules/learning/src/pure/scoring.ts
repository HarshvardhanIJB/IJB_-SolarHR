export interface Marked {
  total: number;
  correct: number;
  scorePercent: number;
  passed: boolean;
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && new Set([...a, ...b]).size === a.length;

/** A question is right only when exactly the right options are chosen. Whole numbers only. */
export function markAttempt(
  questionIds: readonly string[],
  answers: Readonly<Record<string, readonly string[]>>,
  keys: ReadonlyMap<string, readonly string[]>,
  passPercent: number,
): Marked {
  const total = questionIds.length;
  let correct = 0;
  for (const id of questionIds) {
    const key = keys.get(id);
    if (key && same([...new Set(answers[id] ?? [])], key)) correct += 1;
  }
  return {
    total,
    correct,
    scorePercent: total === 0 ? 0 : Math.floor((correct * 100) / total),
    passed: total > 0 && correct * 100 >= passPercent * total,
  };
}
