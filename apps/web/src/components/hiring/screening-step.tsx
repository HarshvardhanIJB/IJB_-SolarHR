'use client';

import { Field, Input, RadioGroup, Textarea } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import {
  validateAnswers,
  type Answers,
  type QuestionDef,
} from '@solarhr/module-recruitment/client';

export interface ApplicantQuestion {
  key: string;
  text: string;
  kind: QuestionDef['kind'];
  options: string[];
  required: boolean;
}

const asDefs = (questions: readonly ApplicantQuestion[]): QuestionDef[] =>
  questions.map((q) => ({ ...q, knockout: null }));

/** The first problem with the answers so far (a question key and what is wrong), or null. */
export function screeningProblem(
  questions: readonly ApplicantQuestion[],
  values: Record<string, string>,
): { key: string; code: string } | null {
  const issue = validateAnswers(asDefs(questions), values as Answers).issues[0];
  return issue ? { key: issue.key, code: issue.code } : null;
}

/**
 * The extra questions an opening asks, inside the apply wizard. Knock-out criteria are never sent
 * to the browser: the applicant only sees the questions.
 */
export function ScreeningStep({
  questions,
  values,
  onChange,
  showProblems,
}: {
  questions: readonly ApplicantQuestion[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  showProblems: boolean;
}) {
  const t = useTranslations('interviews.apply');
  const problem = showProblems ? screeningProblem(questions, values) : null;
  const error = (key: string) =>
    problem?.key === key ? t(`problem.${problem.code as 'required'}`) : undefined;
  return (
    <div className="flex flex-col gap-5" data-testid="screening-step">
      {questions.map((q) => (
        <Field
          key={q.key}
          label={q.text}
          required={q.required}
          optionalLabel={t('optional')}
          error={error(q.key)}
        >
          {q.kind === 'text' ? (
            <Textarea
              rows={3}
              maxLength={1000}
              value={values[q.key] ?? ''}
              onChange={(e) => onChange(q.key, e.target.value)}
            />
          ) : q.kind === 'number' ? (
            <Input
              inputMode="decimal"
              value={values[q.key] ?? ''}
              onChange={(e) => onChange(q.key, e.target.value)}
            />
          ) : (
            <RadioGroup
              aria-label={q.text}
              value={values[q.key] ?? ''}
              onValueChange={(v) => onChange(q.key, v)}
              options={
                q.kind === 'yes_no'
                  ? [
                      { value: 'yes', label: t('yes') },
                      { value: 'no', label: t('no') },
                    ]
                  : q.options.map((o) => ({ value: o, label: o }))
              }
            />
          )}
        </Field>
      ))}
    </div>
  );
}
