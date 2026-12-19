import { z } from 'zod';
import { and, asc, eq, inArray, notInArray } from '@solarhr/db/orm';
import {
  applicationScreening,
  jobOpenings,
  screeningQuestions,
  QUESTION_KINDS,
  type Database,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  hasPermission,
  NotFoundError,
  ValidationError,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { registerApplicationCreatedHook } from '../applications/hooks';
import { loadApplicationFor } from '../interviews/shared';
import { recruitmentPermissions as p } from '../permissions';
import { openingsResource } from '../resources';
import { activeQuestions } from './answers';
import {
  evaluateKnockout,
  knockoutRuleIssues,
  type AnswerValue,
  type KnockoutRule,
  type QuestionDef,
} from './knockout';
export { activeQuestions, checkApplicantAnswers, screeningAnswersSchema } from './answers';

/*
 * REC-12 Screening questions. Question sets per opening are data; the apply wizard asks them and
 * the answers are stored in the application's `extra_answers`. Knock-out criteria only flag an
 * application ("does not meet: …"), which HR can filter on the board; nobody is rejected by them.
 */

// ── settings ─────────────────────────────────────────────────────────────────────────────────────

export interface QuestionView {
  key: string;
  text: string;
  kind: QuestionDef['kind'];
  options: string[];
  required: boolean;
  knockout: KnockoutRule | null;
}

export async function listScreeningQuestions(
  s: ScopedSession,
  openingId: string,
): Promise<QuestionView[]> {
  const settings = hasPermission(s.actor, p['recruitment.interview.settings']);
  if (!settings && !hasPermission(s.actor, p['recruitment.interview.read'])) {
    throw new NotFoundError();
  }
  await s.get(openingsResource, openingId);
  const rows = await activeQuestions(s.tx, s.actor.orgId, openingId);
  // Which answers flag an applicant is part of the settings: only who may edit them reads them.
  return rows.map(({ key, text, kind, options, required, knockout }) => ({
    key,
    text,
    kind,
    options,
    required,
    knockout: settings ? knockout : null,
  }));
}

const questionSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .optional(),
  text: z.string().trim().min(3).max(300),
  kind: z.enum(QUESTION_KINDS),
  options: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  required: z.boolean().default(false),
  knockout: z
    .object({
      accept: z.array(z.string().max(80)).max(12).optional(),
      min: z.number().optional(),
      max: z.number().optional(),
    })
    .nullish(),
});

export const saveQuestionsSchema = z.object({
  openingId: z.uuid(),
  questions: z.array(questionSchema).max(12),
});
export type SaveQuestionsInput = z.input<typeof saveQuestionsSchema>;

const keyFrom = (text: string, taken: Set<string>): string => {
  const base =
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^[0-9]+/, '')
      .slice(0, 28) || 'question';
  let key = base;
  for (let i = 2; taken.has(key); i += 1) key = `${base}_${i}`;
  taken.add(key);
  return key;
};

/** Replaces the question set of an opening. Keys stay as they were so earlier answers keep their meaning. */
export async function saveScreeningQuestions(
  s: ScopedSession,
  raw: SaveQuestionsInput,
): Promise<void> {
  if (!hasPermission(s.actor, p['recruitment.interview.settings'])) throw new NotFoundError();
  const input = saveQuestionsSchema.parse(raw);
  const orgId = s.actor.orgId;
  await s.get(openingsResource, input.openingId);
  const taken = new Set<string>();
  const list = input.questions.map((q) =>
    q.key && !taken.has(q.key) ? (taken.add(q.key), q) : { ...q, key: undefined },
  );
  const withKeys = list.map((q) => ({ ...q, key: q.key ?? keyFrom(q.text, taken) }));
  for (const q of withKeys) {
    if (q.kind === 'choice' && q.options.filter(Boolean).length < 2) {
      throw new ValidationError('errors.interviews.screening.options');
    }
    const issues = knockoutRuleIssues({ kind: q.kind, options: q.options }, q.knockout ?? null);
    if (issues.length > 0) throw new ValidationError(`errors.interviews.screening.${issues[0]}`);
  }
  const keys = withKeys.map((q) => q.key);
  await s.tx
    .delete(screeningQuestions)
    .where(
      and(
        eq(screeningQuestions.orgId, orgId),
        eq(screeningQuestions.openingId, input.openingId),
        keys.length ? notInArray(screeningQuestions.key, keys) : undefined,
      ),
    );
  for (const [position, q] of withKeys.entries()) {
    const values = {
      text: q.text,
      kind: q.kind,
      options: q.kind === 'choice' ? q.options : [],
      required: q.required,
      position,
      knockout: q.knockout ?? null,
      active: true,
      updatedBy: s.actor.userId,
    };
    await s.tx
      .insert(screeningQuestions)
      .values({
        orgId,
        openingId: input.openingId,
        key: q.key,
        ...values,
        createdBy: s.actor.userId,
      })
      .onConflictDoUpdate({
        target: [screeningQuestions.openingId, screeningQuestions.key],
        set: values,
      });
  }
  await s.audit({
    action: 'recruitment.screening_questions.save',
    entityType: 'recruitment.opening',
    entityId: input.openingId,
    after: {
      questions: withKeys.length,
      knockouts: withKeys.filter((q) => q.knockout).length,
    },
  });
}

// ── the apply wizard ─────────────────────────────────────────────────────────────────────────────

/** What the candidate is asked: text, kind, options. The knock-out criteria are never sent. */
export interface PublicQuestion {
  key: string;
  text: string;
  kind: QuestionDef['kind'];
  options: string[];
  required: boolean;
}

export async function listQuestionsForApplicant(
  db: Database,
  actor: Actor,
  slug: string,
): Promise<PublicQuestion[]> {
  if (actor.userType !== 'candidate') throw new AccessDeniedError();
  return withScope(db, actor, async (s) => {
    const [opening] = await s.tx
      .select({ id: jobOpenings.id })
      .from(jobOpenings)
      .where(
        and(
          eq(jobOpenings.orgId, actor.orgId),
          eq(jobOpenings.slug, slug),
          eq(jobOpenings.status, 'published'),
        ),
      );
    if (!opening) throw new NotFoundError();
    const rows = await activeQuestions(s.tx, actor.orgId, opening.id);
    return rows.map(({ key, text, kind, options, required }) => ({
      key,
      text,
      kind,
      options,
      required,
    }));
  });
}

let hooked = false;

/** After an application arrives, check its answers against the knock-out criteria (flag only). */
export function registerScreeningHook(): void {
  if (hooked) return;
  hooked = true;
  registerApplicationCreatedHook(async (s, application) => {
    const questions = await activeQuestions(s.tx, s.actor.orgId, application.openingId);
    if (questions.length === 0) return;
    const stored =
      (application.extraAnswers as { screening?: Record<string, AnswerValue> }).screening ?? {};
    const { knockedOut, failures } = evaluateKnockout(questions, stored);
    await s.tx
      .insert(applicationScreening)
      .values({ applicationId: application.id, orgId: s.actor.orgId, knockedOut, failures })
      .onConflictDoNothing();
  });
}

// ── what HR sees ─────────────────────────────────────────────────────────────────────────────────

export interface ApplicationScreeningView {
  answers: { key: string; question: string; answer: string }[];
  knockedOut: boolean;
  failures: { question: string; answer: string; reason: string }[];
}

export async function getApplicationScreening(
  s: ScopedSession,
  applicationId: string,
): Promise<ApplicationScreeningView | null> {
  const ctx = await loadApplicationFor(s, applicationId, p['recruitment.application.read']);
  const stored = (ctx.application.extraAnswers as { screening?: Record<string, AnswerValue> })
    .screening;
  if (!stored || Object.keys(stored).length === 0) return null;
  const orgId = s.actor.orgId;
  // The wording as it is now; an answer to a question removed since shows under its key.
  const rows = await s.tx
    .select({ key: screeningQuestions.key, text: screeningQuestions.text })
    .from(screeningQuestions)
    .where(
      and(eq(screeningQuestions.orgId, orgId), eq(screeningQuestions.openingId, ctx.openingId)),
    )
    .orderBy(asc(screeningQuestions.position));
  const [flag] = await s.tx
    .select()
    .from(applicationScreening)
    .where(eq(applicationScreening.applicationId, applicationId));
  return {
    // In the order the questions are asked; answers to questions removed since come last.
    answers: Object.entries(stored)
      .map(([key, answer]) => ({
        key,
        question: rows.find((r) => r.key === key)?.text ?? key,
        answer: String(answer),
      }))
      .sort((a, b) => {
        const order = (k: string) => {
          const i = rows.findIndex((r) => r.key === k);
          return i === -1 ? rows.length : i;
        };
        return order(a.key) - order(b.key);
      }),
    knockedOut: flag?.knockedOut ?? false,
    failures: (flag?.failures ?? []).map((f) => ({
      question: f.question,
      answer: f.answer,
      reason: f.reason,
    })),
  };
}

/** Ids of the applications (of those given) that carry a knock-out flag. */
export async function knockedOutIds(
  ex: Executor,
  orgId: string,
  applicationIds: string[],
): Promise<Set<string>> {
  if (applicationIds.length === 0) return new Set();
  const rows = await ex
    .select({ id: applicationScreening.applicationId })
    .from(applicationScreening)
    .where(
      and(
        eq(applicationScreening.orgId, orgId),
        eq(applicationScreening.knockedOut, true),
        inArray(applicationScreening.applicationId, applicationIds),
      ),
    );
  return new Set(rows.map((r) => r.id));
}
