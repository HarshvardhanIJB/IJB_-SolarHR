import type { AnswerValue, ResultQuestion } from './results';

export const TEXT_LIMIT = 1000;
/** Each text question widens every sealed answer of the survey by three times the text limit. */
export const MAX_TEXT_QUESTIONS = 3;

/** Without stray control characters or half letters, which take more room than they look. */
const tidy = (text: string) =>
  text
    .trim()
    .replace(/\p{Cs}/gu, '\uFFFD')
    .replace(/\p{Cc}/gu, (c) => (c === '\n' || c === '\t' ? c : ' '));

export interface AskedQuestion extends ResultQuestion {
  required: boolean;
}

/**
 * The answers as they will be kept, or null when they do not fit the questions. The caller's error
 * never repeats what was sent.
 */
export function cleanAnswers(
  questions: readonly AskedQuestion[],
  raw: Readonly<Record<string, unknown>>,
): Record<string, AnswerValue> | null {
  const out: Record<string, AnswerValue> = {};
  const known = new Set(questions.map((q) => q.id));
  if (Object.keys(raw).some((key) => !known.has(key))) return null;
  const whole = (v: unknown, from: number, to: number): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v >= from && v <= to;
  for (const q of questions) {
    const value = raw[q.id];
    const empty =
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '') ||
      (Array.isArray(value) && value.length === 0);
    if (empty) {
      if (q.required) return null;
      continue;
    }
    if (q.kind === 'text') {
      if (typeof value !== 'string' || value.trim().length > TEXT_LIMIT) return null;
      out[q.id] = tidy(value);
    } else if (q.kind === 'multiple') {
      if (!Array.isArray(value) || !value.every((v) => whole(v, 0, q.options.length - 1)))
        return null;
      out[q.id] = [...new Set(value as number[])].sort((a, b) => a - b);
    } else {
      const [from, to] =
        q.kind === 'scale' ? [1, 5] : q.kind === 'nps' ? [0, 10] : [0, q.options.length - 1];
      if (!whole(value, from, to)) return null;
      out[q.id] = value;
    }
  }
  return out;
}
