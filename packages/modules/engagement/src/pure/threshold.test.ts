import { describe, expect, it } from 'vitest';
import { discloseGroups, type Grouped } from './threshold';
import { questionResults } from './results';

const many = (n: number, groups: Grouped) => Array.from({ length: n }, () => groups);
const HIDDEN = '-';

/** The smallest set of answers that sums and differences of the shown figures can speak of. */
function smallestAtom(answers: readonly Grouped[], attributes: string[], n: number): number {
  const { total, visible } = discloseGroups(answers, attributes, n);
  if (!total) return Number.POSITIVE_INFINITY;
  const atoms = new Map<string, number>();
  for (const a of answers) {
    const key = [...visible]
      .map(([attribute, shown]) => (shown.has(a[attribute] ?? HIDDEN) ? a[attribute] : HIDDEN))
      .join('|');
    atoms.set(key, (atoms.get(key) ?? 0) + 1);
  }
  return Math.min(...atoms.values());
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

  it('holds every atom at the minimum or more, whatever the mix', () => {
    // A fixed pseudo-random sequence: the same cases on every run.
    let seed = 7;
    const pick = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * max);
    };
    const attributes = ['department', 'location', 'band', 'tenure'];
    for (let run = 0; run < 600; run += 1) {
      const n = 3 + pick(4);
      const spread = 2 + pick(4);
      const answers: Grouped[] = Array.from({ length: n + pick(60) }, () =>
        Object.fromEntries(
          attributes.map((a) => [
            a,
            pick(10) === 0 ? null : `v${Math.min(pick(spread), pick(spread))}`,
          ]),
        ),
      );
      expect(smallestAtom(answers, attributes, n)).toBeGreaterThanOrEqual(n);
    }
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
