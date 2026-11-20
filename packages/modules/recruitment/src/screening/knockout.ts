/*
 * Screening questions: checking an applicant's answers and flagging knock-out criteria. A flag
 * only marks the application ("does not meet: …"); nothing here ever rejects anyone. Pure; the
 * apply wizard imports it for instant feedback and the server runs it again.
 */

export const questionKinds = ['text', 'choice', 'number', 'yes_no'] as const;
export type QuestionKind = (typeof questionKinds)[number];

export interface KnockoutRule {
  /** `choice` and `yes_no`: the answers that meet the requirement. */
  accept?: string[] | undefined;
  /** `number`: the allowed range, either end optional. */
  min?: number | undefined;
  max?: number | undefined;
}

export interface QuestionDef {
  key: string;
  text: string;
  kind: QuestionKind;
  options: string[];
  required: boolean;
  knockout: KnockoutRule | null;
}

export type AnswerValue = string | number | boolean;
export type Answers = Record<string, AnswerValue | null | undefined>;

export interface KnockoutFailure {
  questionKey: string;
  question: string;
  answer: string;
  /** `answer` is not an accepted one; `below` or `above` the allowed range. */
  reason: 'answer' | 'below' | 'above';
}

export interface AnswerIssue {
  key: string;
  /** `required`, `option`, `number`, `tooLong`. */
  code: 'required' | 'option' | 'number' | 'tooLong';
}

export const TEXT_ANSWER_MAX = 1000;
export const YES_NO = ['yes', 'no'] as const;

const blank = (v: AnswerValue | null | undefined) =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** Turns a typed answer into the stored form: `yes`/`no`, trimmed text, a finite number. */
export function normaliseAnswer(
  question: QuestionDef,
  value: AnswerValue | null | undefined,
): AnswerValue | null {
  if (blank(value)) return null;
  switch (question.kind) {
    case 'yes_no': {
      if (value === true || value === 'yes') return 'yes';
      if (value === false || value === 'no') return 'no';
      return null;
    }
    case 'number': {
      const n = typeof value === 'number' ? value : Number(String(value).trim());
      return Number.isFinite(n) ? n : null;
    }
    default:
      return String(value).trim();
  }
}

/** Problems with the answers an applicant gave, and the answers in their stored form. */
export function validateAnswers(
  questions: readonly QuestionDef[],
  answers: Answers,
): { issues: AnswerIssue[]; clean: Record<string, AnswerValue> } {
  const issues: AnswerIssue[] = [];
  const clean: Record<string, AnswerValue> = {};
  for (const q of questions) {
    const raw = answers[q.key];
    if (blank(raw)) {
      if (q.required) issues.push({ key: q.key, code: 'required' });
      continue;
    }
    const value = normaliseAnswer(q, raw);
    if (value === null) {
      issues.push({ key: q.key, code: q.kind === 'number' ? 'number' : 'option' });
      continue;
    }
    if (q.kind === 'choice' && !q.options.includes(String(value))) {
      issues.push({ key: q.key, code: 'option' });
      continue;
    }
    if (q.kind === 'text' && String(value).length > TEXT_ANSWER_MAX) {
      issues.push({ key: q.key, code: 'tooLong' });
      continue;
    }
    clean[q.key] = value;
  }
  return { issues, clean };
}

/** Which knock-out criteria an applicant's (already validated) answers do not meet. */
export function evaluateKnockout(
  questions: readonly QuestionDef[],
  answers: Record<string, AnswerValue>,
): { knockedOut: boolean; failures: KnockoutFailure[] } {
  const failures: KnockoutFailure[] = [];
  for (const q of questions) {
    const rule = q.knockout;
    const value = answers[q.key];
    // No answer to an optional question is not a failure: nothing was claimed.
    if (!rule || value === undefined) continue;
    if (q.kind === 'number') {
      const n = Number(value);
      if (rule.min !== undefined && n < rule.min) {
        failures.push({
          questionKey: q.key,
          question: q.text,
          answer: String(value),
          reason: 'below',
        });
      } else if (rule.max !== undefined && n > rule.max) {
        failures.push({
          questionKey: q.key,
          question: q.text,
          answer: String(value),
          reason: 'above',
        });
      }
    } else if (q.kind === 'choice' || q.kind === 'yes_no') {
      if (rule.accept && rule.accept.length > 0 && !rule.accept.includes(String(value))) {
        failures.push({
          questionKey: q.key,
          question: q.text,
          answer: String(value),
          reason: 'answer',
        });
      }
    }
  }
  return { knockedOut: failures.length > 0, failures };
}

/** Problems with a knock-out rule HR is saving (empty means it can be stored). */
export function knockoutRuleIssues(
  q: Pick<QuestionDef, 'kind' | 'options'>,
  rule: KnockoutRule | null,
): string[] {
  if (!rule) return [];
  if (q.kind === 'text') return ['textCannotKnockOut'];
  if (q.kind === 'number') {
    if (rule.min === undefined && rule.max === undefined) return ['rangeMissing'];
    if (rule.min !== undefined && rule.max !== undefined && rule.min > rule.max)
      return ['rangeOrder'];
    return [];
  }
  const accept = rule.accept ?? [];
  if (accept.length === 0) return ['acceptMissing'];
  const allowed = q.kind === 'yes_no' ? [...YES_NO] : q.options;
  return accept.every((a) => allowed.includes(a)) ? [] : ['acceptUnknown'];
}
