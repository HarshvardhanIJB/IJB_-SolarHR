import { describe, expect, it } from 'vitest';
import { discloseGroups, type Grouped } from './threshold';
import { questionResults } from './results';

const many = (n: number, groups: Grouped) => Array.from({ length: n }, () => groups);
const HIDDEN = '-';

/**
 * The smallest set of people that sums and differences of the shown figures can speak of: among
 * those who answered, and among those who skipped (when any breakdown is shown at all).
 */
function smallestAtom(
  answers: readonly Grouped[],
  attributes: string[],
  n: number,
  skipped: readonly Grouped[] = [],
): number {
  const { total, visible } = discloseGroups(answers, attributes, n, skipped);
  if (!total) return Number.POSITIVE_INFINITY;
  const atomsOf = (people: readonly Grouped[]) => {
    const atoms = new Map<string, number>();
    for (const a of people) {
      const key = [...visible]
        .map(([attribute, shown]) => (shown.has(a[attribute] ?? HIDDEN) ? a[attribute] : HIDDEN))
        .join('|');
      atoms.set(key, (atoms.get(key) ?? 0) + 1);
    }
    return [...atoms.values()];
  };
  return Math.min(...atomsOf(answers), ...(visible.size > 0 ? atomsOf(skipped) : []));
}

const shownOf = (answers: readonly Grouped[], attributes: string[], n = 5) =>
  Object.fromEntries(
    [...discloseGroups(answers, attributes, n).visible].map(([k, v]) => [k, [...v].sort()]),
  );

describe('which groups may be shown', () => {
  it('shows nothing below the minimum', () => {
    const d = discloseGroups(many(4, { department: 'a' }), ['department'], 5);
    expect(d.total).toBe(false);
  });

  it('hides a department of one and whatever else is needed so it cannot be subtracted', () => {
    const answers = [...many(1, { department: 'solo' }), ...many(6, { department: 'six' })];
    // Showing "six" would leave total less six = the one.
    expect(shownOf(answers, ['department'])).toEqual({});
  });

  it('shows the large group when the rest together is large enough', () => {
    const answers = [
      ...many(1, { department: 'solo' }),
      ...many(4, { department: 'four' }),
      ...many(6, { department: 'six' }),
    ];
    expect(shownOf(answers, ['department'])).toEqual({ department: ['six'] });
  });

  it('shows neither of a group of four beside a group of six', () => {
    const answers = [...many(4, { department: 'four' }), ...many(6, { department: 'six' })];
    expect(shownOf(answers, ['department'])).toEqual({});
  });

  it('never publishes two breakdowns whose cells differ by one person', () => {
    // Department p (6) sits inside the team band (7): the difference is one person.
    const answers = [
      ...many(6, { department: 'p', band: 'team' }),
      ...many(1, { department: 'q', band: 'team' }),
      ...many(5, { department: 'q', band: 'managers' }),
    ];
    const shown = shownOf(answers, ['department', 'band']);
    expect(shown.department).toEqual(['p', 'q']);
    expect(shown.band ?? []).not.toContain('team');
    expect(smallestAtom(answers, ['department', 'band'], 5)).toBeGreaterThanOrEqual(5);
  });

  it('counts answers that belong to no nameable group as hidden', () => {
    const answers = [...many(2, { department: null }), ...many(8, { department: 'a' })];
    expect(shownOf(answers, ['department'])).toEqual({});
  });

  it('shows what is safe to show', () => {
    const answers = [...many(6, { department: 'a' }), ...many(5, { department: 'b' })];
    expect(shownOf(answers, ['department'])).toEqual({ department: ['a', 'b'] });
    const skipping = (skipped: Grouped[]) =>
      [...discloseGroups(answers, ['department'], 5, skipped).visible].map(([k, v]) => [
        k,
        [...v].sort(),
      ]);
    // Five who skipped are as anonymous as five who answered; one is not.
    expect(skipping(many(5, { department: 'a' }))).toEqual([['department', ['a', 'b']]]);
    expect(skipping(many(1, { department: 'a' }))).toEqual([]);
  });

  it('holds every atom at the minimum or more, whatever the mix, without hiding what it need not', () => {
    // A fixed pseudo-random sequence: the same cases on every run.
    let seed = 7;
    const pick = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    const attributes = ['department', 'location', 'band', 'tenure'];
    let shownSomething = 0;
    let wholeChecked = 0;
    for (let run = 0; run < 600; run += 1) {
      const n = 3 + pick(4);
      const spread = 2 + pick(4);
      const gaps = run % 2 === 0;
      const one = (): Grouped =>
        Object.fromEntries(
          attributes.map((a) => [
            a,
            gaps && pick(10) === 0 ? null : `v${Math.min(pick(spread), pick(spread))}`,
          ]),
        );
      const answers = Array.from({ length: n + pick(60) }, one);
      const skipped = Array.from({ length: run % 3 === 0 ? pick(9) : 0 }, one);
      expect(smallestAtom(answers, attributes, n, skipped)).toBeGreaterThanOrEqual(n);
      const { visible } = discloseGroups(answers, attributes, n, skipped);
      if (visible.size > 0) shownSomething += 1;
      // The first breakdown, when safe on its own, is shown whole: no nulls, nobody skipped and
      // every group at the minimum.
      const sizes = new Map<string, number>();
      for (const a of answers)
        sizes.set(String(a.department), (sizes.get(String(a.department)) ?? 0) + 1);
      if (skipped.length === 0 && !sizes.has('null') && [...sizes.values()].every((x) => x >= n)) {
        wholeChecked += 1;
        expect(visible.get('department')).toEqual(new Set(sizes.keys()));
      }
    }
    expect(shownSomething).toBeGreaterThan(150);
    expect(wholeChecked).toBeGreaterThan(20);
  });
});

describe('figures of a survey', () => {
  const questions = [
    { id: 's', kind: 'scale' as const, prompt: 'How was it?', options: [] },
    { id: 't', kind: 'text' as const, prompt: 'Why?', options: [] },
  ];
  const answers = Array.from({ length: 8 }, (_, i) => ({
    answers: { s: i < 6 ? 5 : 1, ...(i < 4 ? { t: `words ${8 - i}` } : {}) },
    groups: { department: 'a' },
  }));

  it('holds each question to the minimum among those who answered it', () => {
    const [scale, text] = questionResults(questions, answers, ['department'], 5);
    expect(scale).toMatchObject({ shown: true, total: { answered: 8, averageTenths: 40 } });
    expect(text).toMatchObject({ shown: false });
  });

  it('hides a group whose skipping would show by comparing two questions', () => {
    const asked = [
      { id: 'all', kind: 'scale' as const, prompt: 'All answer', options: [] },
      { id: 'some', kind: 'scale' as const, prompt: 'Some answer', options: [] },
    ];
    // Six in each of two departments; one person of "x" skips the second question.
    const given = Array.from({ length: 12 }, (_, i) => ({
      answers: { all: 4, ...(i === 0 ? {} : { some: 4 }) },
      groups: { department: i < 6 ? 'x' : 'y' },
    }));
    const [all, some] = questionResults(asked, given, ['department'], 5);
    expect(all).toMatchObject({
      shown: true,
      breakdowns: [{ groups: [{ value: 'x' }, { value: 'y' }] }],
    });
    // Hiding "x" alone would leave total less "y" to say the same: both are hidden.
    expect(some).toMatchObject({ shown: true, breakdowns: [{ groups: [], withheld: true }] });
  });

  it('lists written answers without groups, sorted by what they say', () => {
    const [, text] = questionResults(questions, answers, ['department'], 4);
    expect(text).toEqual({
      id: 't',
      kind: 'text',
      prompt: 'Why?',
      options: [],
      shown: true,
      texts: ['words 5', 'words 6', 'words 7', 'words 8'],
    });
  });

  it('counts eNPS as promoters less detractors', () => {
    const scores = [10, 9, 9, 8, 7, 6, 0, 10];
    const [result] = questionResults(
      [{ id: 'n', kind: 'nps', prompt: 'Recommend?', options: [] }],
      scores.map((n) => ({ answers: { n }, groups: {} })),
      [],
      5,
    );
    expect(result).toMatchObject({
      shown: true,
      total: { enps: { promoters: 4, passives: 2, detractors: 2, score: 25 } },
    });
  });
});
