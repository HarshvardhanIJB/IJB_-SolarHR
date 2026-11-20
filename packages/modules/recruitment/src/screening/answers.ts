import { z } from 'zod';
import { and, asc, eq } from '@solarhr/db/orm';
import { screeningQuestions, type Executor } from '@solarhr/db';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import { validateAnswers, type Answers, type AnswerValue, type QuestionDef } from './knockout';

/* What the apply wizard needs from the question sets: no other module of recruitment is imported here. */

type QuestionRow = typeof screeningQuestions.$inferSelect;

const toDef = (r: QuestionRow): QuestionDef => ({
  key: r.key,
  text: r.text,
  kind: r.kind as QuestionDef['kind'],
  options: r.options,
  required: r.required,
  knockout: r.knockout,
});

export async function activeQuestions(
  ex: Executor,
  orgId: string,
  openingId: string,
): Promise<QuestionDef[]> {
  const rows = await ex
    .select()
    .from(screeningQuestions)
    .where(
      and(
        eq(screeningQuestions.orgId, orgId),
        eq(screeningQuestions.openingId, openingId),
        eq(screeningQuestions.active, true),
      ),
    )
    .orderBy(asc(screeningQuestions.position));
  return rows.map(toDef);
}

/** Checks an applicant's answers against the opening's questions; returns the stored form. */
export async function checkApplicantAnswers(
  s: ScopedSession,
  openingId: string,
  answers: Answers | undefined,
): Promise<Record<string, AnswerValue>> {
  const questions = await activeQuestions(s.tx, s.actor.orgId, openingId);
  if (questions.length === 0) return {};
  const { issues, clean } = validateAnswers(questions, answers ?? {});
  if (issues.length > 0)
    throw new ValidationError(`errors.interviews.screening.answer_${issues[0]!.code}`);
  return clean;
}

export const screeningAnswersSchema = z
  .record(
    z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    z.union([z.string().max(1200), z.number(), z.boolean()]),
  )
  .optional();
