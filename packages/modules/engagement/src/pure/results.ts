import { discloseGroups, type Grouped } from './threshold';

/*
 * Figures of a survey from its answers. Pure. For an anonymous survey every figure passes through
 * `discloseGroups`, per question over the people who answered that question.
 */

export type QuestionKind = 'scale' | 'single' | 'multiple' | 'text' | 'nps';

export interface ResultQuestion {
  id: string;
  kind: QuestionKind;
  prompt: string;
  options: readonly string[];
}

export type AnswerValue = number | readonly number[] | string;

export interface ResultAnswer {
  answers: Readonly<Record<string, AnswerValue | undefined>>;
  groups: Grouped;
}

export interface Figures {
  /** People who answered the question in this set. */
  answered: number;
  /** Count per scale step (1–5), per option, or per recommend score (0–10). */
  counts: number[];
  /** Scale only: the average, in tenths (41 = 4.1). */
  averageTenths: number | null;
  /** Recommend only. */
  enps: Enps | null;
}

export interface Enps {
  promoters: number;
  passives: number;
  detractors: number;
  /** Promoters less detractors, as a whole percentage of those who answered (-100 to 100). */
  score: number;
}

export interface GroupFigures {
  value: string;
  figures: Figures;
}

export interface Breakdown {
  attribute: string;
  groups: GroupFigures[];
  /** Some answers are in no shown group (too few to show on their own). */
  withheld: boolean;
}

export type QuestionResult =
  | { id: string; kind: 'text'; prompt: string; options: []; shown: false }
  | { id: string; kind: 'text'; prompt: string; options: []; shown: true; texts: string[] }
  | {
      id: string;
      kind: Exclude<QuestionKind, 'text'>;
      prompt: string;
      options: string[];
      shown: false;
    }
  | {
      id: string;
      kind: Exclude<QuestionKind, 'text'>;
      prompt: string;
      options: string[];
      shown: true;
      total: Figures;
      breakdowns: Breakdown[];
    };

export function enpsOf(scores: readonly number[]): Enps {
  const promoters = scores.filter((s) => s >= 9).length;
  const detractors = scores.filter((s) => s <= 6).length;
  const n = scores.length;
  return {
    promoters,
    detractors,
    passives: n - promoters - detractors,
    score: n === 0 ? 0 : Math.round((100 * (promoters - detractors)) / n),
  };
}

function figuresOf(question: ResultQuestion, values: readonly AnswerValue[]): Figures {
  const size =
    question.kind === 'scale' ? 5 : question.kind === 'nps' ? 11 : question.options.length;
  const offset = question.kind === 'scale' ? 1 : 0;
  const counts = Array.from({ length: size }, () => 0);
  const numbers: number[] = [];
  for (const value of values) {
    for (const item of Array.isArray(value) ? value : [value as number]) {
      const at = (item as number) - offset;
      if (at >= 0 && at < size) counts[at]! += 1;
      numbers.push(item as number);
    }
  }
  return {
    answered: values.length,
    counts,
    averageTenths:
      question.kind === 'scale' && numbers.length > 0
        ? Math.round((10 * numbers.reduce((a, b) => a + b, 0)) / numbers.length)
        : null,
    enps: question.kind === 'nps' ? enpsOf(numbers) : null,
  };
}

/** `n` of 0 shows everything (a named survey, where the reader may see each answer anyway). */
export function questionResults(
  questions: readonly ResultQuestion[],
  answers: readonly ResultAnswer[],
  attributes: readonly string[],
  n: number,
): QuestionResult[] {
  return questions.map((question): QuestionResult => {
    const given = answers.filter((a) => a.answers[question.id] !== undefined);
    const enough = given.length >= Math.max(n, 1);
    const { id, prompt } = question;
    if (question.kind === 'text') {
      if (!enough) return { id, kind: 'text', prompt, options: [], shown: false };
      // Sorted by what they say: the order of arrival is not kept and not implied.
      const texts = given
        .map((a) => String(a.answers[question.id]))
        .sort((a, b) => a.localeCompare(b));
      return { id, kind: 'text', prompt, options: [], shown: true, texts };
    }
    const kind = question.kind;
    const options = [...question.options];
    if (!enough) return { id, kind, prompt, options, shown: false };
    const disclosure = discloseGroups(
      given.map((a) => a.groups),
      attributes,
      Math.max(n, 1),
      answers.filter((a) => a.answers[question.id] === undefined).map((a) => a.groups),
    );
    const figures = (of: readonly ResultAnswer[]) =>
      figuresOf(
        question,
        of.map((a) => a.answers[question.id]!),
      );
    const breakdowns: Breakdown[] = attributes.map((attribute) => {
      const values = [...(disclosure.visible.get(attribute) ?? [])].sort((a, b) =>
        a.localeCompare(b),
      );
      const groups = values.map((value) => ({
        value,
        figures: figures(given.filter((a) => a.groups[attribute] === value)),
      }));
      const inShown = groups.reduce((sum, g) => sum + g.figures.answered, 0);
      return { attribute, groups, withheld: inShown < given.length };
    });
    return { id, kind, prompt, options, shown: true, total: figures(given), breakdowns };
  });
}
