/*
 * The consolidated view of feedback: ratings side by side per competency, the spread between
 * interviewers and the tally of recommendations. Pure; the service decides who may see what
 * before anything reaches this function.
 */

export const recommendations = ['strong_hire', 'hire', 'no_hire', 'strong_no_hire'] as const;
export type Recommendation = (typeof recommendations)[number];

export const isRecommendation = (value: unknown): value is Recommendation =>
  typeof value === 'string' && (recommendations as readonly string[]).includes(value);

export interface CompetencyDef {
  key: string;
  name: string;
  description: string;
}

export interface SubmittedCard {
  scorecardId: string;
  interviewerId: string;
  interviewerName: string;
  recommendation: Recommendation;
  ratings: Record<string, { rating: number; note: string }>;
}

export interface CompetencyRow {
  key: string;
  name: string;
  description: string;
  ratings: { interviewerId: string; rating: number; note: string }[];
  /** One decimal, null when nobody rated it. */
  average: number | null;
  min: number | null;
  max: number | null;
  /** Highest minus lowest rating. */
  spread: number;
  /** The interviewers disagree by at least `DISAGREEMENT_SPREAD` points. */
  disagreement: boolean;
}

export interface Consolidated {
  competencies: CompetencyRow[];
  tally: Record<Recommendation, number>;
  total: number;
  average: number | null;
  leaning: 'hire' | 'no_hire' | 'split' | 'none';
}

/** A spread of two points or more on the scale is shown as disagreement. */
export const DISAGREEMENT_SPREAD = 2;

const round1 = (n: number) => Math.round(n * 10) / 10;

export function consolidate(
  competencies: readonly CompetencyDef[],
  cards: readonly SubmittedCard[],
): Consolidated {
  const rows: CompetencyRow[] = competencies.map((def) => {
    const ratings = cards
      .map((card) => {
        const entry = card.ratings[def.key];
        return entry
          ? { interviewerId: card.interviewerId, rating: entry.rating, note: entry.note }
          : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const values = ratings.map((r) => r.rating);
    const min = values.length ? Math.min(...values) : null;
    const max = values.length ? Math.max(...values) : null;
    const spread = min !== null && max !== null ? max - min : 0;
    return {
      ...def,
      ratings,
      average: values.length ? round1(values.reduce((a, b) => a + b, 0) / values.length) : null,
      min,
      max,
      spread,
      disagreement: spread >= DISAGREEMENT_SPREAD,
    };
  });
  const tally: Record<Recommendation, number> = {
    strong_hire: 0,
    hire: 0,
    no_hire: 0,
    strong_no_hire: 0,
  };
  for (const card of cards) tally[card.recommendation] += 1;
  const all = cards.flatMap((card) => Object.values(card.ratings).map((r) => r.rating));
  const positive = tally.strong_hire + tally.hire;
  const negative = tally.no_hire + tally.strong_no_hire;
  return {
    competencies: rows,
    tally,
    total: cards.length,
    average: all.length ? round1(all.reduce((a, b) => a + b, 0) / all.length) : null,
    leaning:
      cards.length === 0
        ? 'none'
        : positive > 0 && negative > 0
          ? 'split'
          : positive > 0
            ? 'hire'
            : 'no_hire',
  };
}
