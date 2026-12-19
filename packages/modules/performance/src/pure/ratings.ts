export interface RatingStep {
  value: number;
  label: string;
  description: string;
}

export interface TemplateQuestion {
  key: string;
  section: 'self' | 'manager' | 'peer';
  prompt: string;
  kind: 'text' | 'rating';
  required: boolean;
}

/** Problems of a rating scale: at least two steps, whole values strictly ascending, every step named. */
export function scaleProblems(scale: readonly RatingStep[]): string[] {
  const problems: string[] = [];
  if (scale.length < 2) problems.push('scaleTooShort');
  if (scale.length > 10) problems.push('scaleTooLong');
  for (let i = 0; i < scale.length; i += 1) {
    const step = scale[i]!;
    if (!Number.isInteger(step.value)) problems.push('scaleValueWhole');
    if (i > 0 && step.value <= scale[i - 1]!.value) problems.push('scaleAscending');
    if (step.label.trim() === '') problems.push('scaleLabel');
  }
  return [...new Set(problems)];
}

export function isRatingOf(scale: readonly RatingStep[], value: number): boolean {
  return scale.some((step) => step.value === value);
}

export function labelOf(
  scale: readonly RatingStep[],
  value: number | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  return scale.find((step) => step.value === value)?.label ?? null;
}

/** Problems of the questions of a template. */
export function questionProblems(questions: readonly TemplateQuestion[]): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const q of questions) {
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(q.key)) problems.push('questionKey');
    if (keys.has(q.key)) problems.push('questionKeyTwice');
    keys.add(q.key);
    if (q.prompt.trim() === '') problems.push('questionPrompt');
  }
  for (const section of ['self', 'manager'] as const) {
    if (!questions.some((q) => q.section === section)) problems.push(`noQuestion_${section}`);
  }
  if (!questions.some((q) => q.section === 'manager' && q.kind === 'rating'))
    problems.push('noManagerRating');
  return [...new Set(problems)];
}

/** The template for a grade: the one that names it, else the default (the one with no grades). */
export function pickTemplate<T extends { id: string; gradeIds: readonly string[] }>(
  templates: readonly T[],
  gradeId: string | null,
): T | null {
  if (gradeId) {
    const named = templates.find((t) => t.gradeIds.includes(gradeId));
    if (named) return named;
  }
  return templates.find((t) => t.gradeIds.length === 0) ?? null;
}

/** Answers of the required questions of a section that are still empty. */
export function missingAnswers(
  questions: readonly TemplateQuestion[],
  section: TemplateQuestion['section'],
  answers: Readonly<Record<string, string>>,
  rating: number | null,
): string[] {
  const missing: string[] = [];
  for (const q of questions) {
    if (q.section !== section || !q.required) continue;
    if (q.kind === 'rating') {
      if (rating === null) missing.push(q.key);
    } else if ((answers[q.key] ?? '').trim() === '') missing.push(q.key);
  }
  return missing;
}
