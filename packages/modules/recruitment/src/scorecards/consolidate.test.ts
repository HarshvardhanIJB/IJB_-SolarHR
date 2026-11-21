import { describe, expect, it } from 'vitest';
import { consolidate, type CompetencyDef, type SubmittedCard } from './consolidate';

const competencies: CompetencyDef[] = [
  { key: 'technical', name: 'Technical depth', description: '' },
  { key: 'communication', name: 'Communication', description: '' },
];
const card = (
  id: string,
  recommendation: SubmittedCard['recommendation'],
  ratings: Record<string, number>,
): SubmittedCard => ({
  scorecardId: `sc-${id}`,
  interviewerId: id,
  interviewerName: id,
  recommendation,
  ratings: Object.fromEntries(
    Object.entries(ratings).map(([k, rating]) => [k, { rating, note: '' }]),
  ),
});

describe('consolidate', () => {
  it('puts every interviewer’s rating side by side per competency', () => {
    const out = consolidate(competencies, [
      card('a', 'hire', { technical: 4, communication: 3 }),
      card('b', 'strong_hire', { technical: 5, communication: 3 }),
    ]);
    const tech = out.competencies.find((c) => c.key === 'technical')!;
    expect(tech.ratings.map((r) => r.rating)).toEqual([4, 5]);
    expect(tech.average).toBe(4.5);
    expect(tech.spread).toBe(1);
    expect(tech.disagreement).toBe(false);
  });

  it('shows disagreement from a spread of two points', () => {
    const out = consolidate(competencies, [
      card('a', 'hire', { technical: 2, communication: 3 }),
      card('b', 'hire', { technical: 4, communication: 3 }),
    ]);
    expect(out.competencies[0]!.spread).toBe(2);
    expect(out.competencies[0]!.disagreement).toBe(true);
    expect(out.competencies[1]!.disagreement).toBe(false);
  });

  it('tallies recommendations and says which way the panel leans', () => {
    const all = (r: SubmittedCard['recommendation'][]) =>
      consolidate(
        competencies,
        r.map((x, i) => card(String(i), x, { technical: 3 })),
      );
    expect(all(['hire', 'strong_hire']).leaning).toBe('hire');
    expect(all(['no_hire', 'strong_no_hire']).leaning).toBe('no_hire');
    expect(all(['hire', 'no_hire']).leaning).toBe('split');
    expect(all([]).leaning).toBe('none');
    expect(all(['hire', 'hire', 'no_hire']).tally).toEqual({
      strong_hire: 0,
      hire: 2,
      no_hire: 1,
      strong_no_hire: 0,
    });
  });

  it('leaves a competency nobody rated empty instead of inventing a number', () => {
    const out = consolidate(competencies, [card('a', 'hire', { technical: 4 })]);
    const comm = out.competencies.find((c) => c.key === 'communication')!;
    expect(comm.average).toBeNull();
    expect(comm.ratings).toEqual([]);
    expect(comm.spread).toBe(0);
  });

  it('averages one decimal', () => {
    const out = consolidate(competencies, [
      card('a', 'hire', { technical: 4 }),
      card('b', 'hire', { technical: 3 }),
      card('c', 'hire', { technical: 3 }),
    ]);
    expect(out.competencies[0]!.average).toBe(3.3);
  });
});
