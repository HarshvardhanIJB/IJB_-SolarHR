/*
 * Which groups of an anonymous result may be shown. Pure: no database.
 *
 * A published figure is a sum over a set of answers: the total, and one set per shown cell of each
 * breakdown. A reader can add and subtract published figures, so it is not enough that each shown
 * cell holds `n` answers. Take the answers that fall in exactly the same shown cells (an "atom").
 * Anything a reader can work out by adding and subtracting is the same for every member of an atom,
 * so it speaks of whole atoms only. Holding every atom at 0 or at least `n` therefore means that no
 * sum or difference of published figures describes fewer than `n` people, whichever breakdowns are
 * combined.
 *
 * People who skipped a question count too: a question's figures beside another's show how many of a
 * group skipped it. So every atom also holds either nobody who skipped or at least `n` of them.
 */

/** One answer's group per attribute; null or absent means it belongs to no nameable group. */
export type Grouped = Readonly<Record<string, string | null | undefined>>;

export interface Disclosure {
  /** False when the whole set is below `n`: nothing at all may be shown. */
  total: boolean;
  /** Per attribute, the values whose cell may be shown. An attribute with none is left out. */
  visible: Map<string, Set<string>>;
}

const HIDDEN = '\u0000hidden';
const SEPARATOR = '\u0001';

export function discloseGroups(
  answers: readonly Grouped[],
  attributes: readonly string[],
  n: number,
  /** Those of the survey's respondents who skipped this question. */
  skipped: readonly Grouped[] = [],
): Disclosure {
  const visible = new Map<string, Set<string>>();
  if (answers.length < n) return { total: false, visible };
  const everyone = [...answers, ...skipped];

  // The atom each respondent is in, over the breakdowns accepted so far.
  let atoms: string[] = everyone.map(() => '');

  for (const attribute of attributes) {
    const sizes = new Map<string, number>();
    for (const answer of answers) {
      const value = answer[attribute];
      if (value != null) sizes.set(value, (sizes.get(value) ?? 0) + 1);
    }
    const shown = new Set([...sizes].filter(([, size]) => size >= n).map(([value]) => value));

    while (shown.size > 0) {
      const next = everyone.map((answer, i) => {
        const value = answer[attribute];
        return `${atoms[i]}${SEPARATOR}${value != null && shown.has(value) ? value : HIDDEN}`;
      });
      const counts = new Map<string, { answered: number; skipped: number }>();
      next.forEach((atom, i) => {
        const count = counts.get(atom) ?? { answered: 0, skipped: 0 };
        count[i < answers.length ? 'answered' : 'skipped'] += 1;
        counts.set(atom, count);
      });
      const few = (count: number) => count > 0 && count < n;
      const small = [...counts]
        .filter(([, count]) => few(count.answered) || few(count.skipped))
        .map(([atom]) => atom);
      if (small.length === 0) {
        atoms = next;
        visible.set(attribute, shown);
        break;
      }
      shown.delete(valueToHide(everyone, atoms, next, small.sort()[0]!, attribute, shown, sizes));
    }
  }
  return { total: true, visible };
}

/**
 * The shown value to hide so that the atom `small` can grow or disappear: the atom's own value, or,
 * when it is the hidden remainder, the smallest shown value that shares the remainder's earlier
 * cells.
 */
function valueToHide(
  answers: readonly Grouped[],
  before: readonly string[],
  after: readonly string[],
  small: string,
  attribute: string,
  shown: ReadonlySet<string>,
  sizes: ReadonlyMap<string, number>,
): string {
  const member = after.indexOf(small);
  const own = answers[member]![attribute];
  if (own != null && shown.has(own)) return own;
  const here = new Map<string, number>();
  answers.forEach((answer, i) => {
    const value = answer[attribute];
    if (value != null && shown.has(value) && before[i] === before[member]) {
      here.set(value, (here.get(value) ?? 0) + 1);
    }
  });
  const pool = here.size > 0 ? here : new Map([...shown].map((v) => [v, sizes.get(v) ?? 0]));
  return [...pool].sort(
    (a, b) =>
      a[1] - b[1] || (sizes.get(a[0]) ?? 0) - (sizes.get(b[0]) ?? 0) || a[0].localeCompare(b[0]),
  )[0]![0];
}
