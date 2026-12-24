import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, lt, sql } from '@solarhr/db/orm';
import {
  SURVEY_REPEATS,
  engagementSurveyNamedResponses,
  engagementSurveyParticipations,
  engagementSurveyResponses,
  engagementSurveys,
  type SurveyQuestion,
  type SurveyRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { audienceInput, peopleIn } from './audience';
import {
  holdsOrgWide,
  me,
  orgToday,
  peopleOn,
  personNames,
  placeNames,
  requireOrgWide,
  requirePermission,
  type Person,
} from './context';
import { LINKS, engagementEvents, tell } from './events';
import { GROUP_ATTRIBUTES, inAudience, storedGroups, type GroupAttribute } from './pure/audience';
import { addDays, daysBetween, nextOpening, type Repeats } from './pure/dates';
import { MAX_TEXT_QUESTIONS, cleanAnswers } from './pure/questions';
import { questionResults, type Enps, type QuestionResult, type ResultAnswer } from './pure/results';
import { addAnonymousAnswer, anonymousAnswers, answerSize, seal, unseal } from './sealed';
import { loadSettings } from './settings';

export const AUDIT_SURVEY = 'engagement.survey';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const questionInput = z.strictObject({
  id: z.string().max(40).optional(),
  kind: z.enum(['scale', 'single', 'multiple', 'text', 'nps']),
  prompt: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(120)).max(12).default([]),
  required: z.boolean().default(true),
});

export const surveyInput = z.strictObject({
  title: z.string().trim().min(1).max(120),
  intro: z.string().trim().max(1000).default(''),
  anonymous: z.boolean(),
  groupAttributes: z.array(z.enum(GROUP_ATTRIBUTES)).max(4).default([]),
  audience: audienceInput,
  questions: z.array(questionInput).min(1).max(30),
  opensOn: day,
  closesOn: day,
  repeats: z.enum(SURVEY_REPEATS).default('none'),
});
export type SurveyInput = z.input<typeof surveyInput>;

/** Days between two runs, at the shortest, for a run to close before the next opens. */
const SHORTEST_GAP: Record<Repeats, number> = {
  none: Number.POSITIVE_INFINITY,
  weekly: 7,
  fortnightly: 14,
  monthly: 28,
  quarterly: 89,
};

function parseSurvey(raw: SurveyInput) {
  const parsed = surveyInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.survey');
  const input = parsed.data;
  if (input.closesOn < input.opensOn) throw new ValidationError('errors.engagement.surveyDates');
  if (daysBetween(input.opensOn, input.closesOn) >= SHORTEST_GAP[input.repeats]) {
    throw new ValidationError('errors.engagement.surveyOverlap');
  }
  if (input.questions.filter((q) => q.kind === 'text').length > MAX_TEXT_QUESTIONS) {
    throw new ValidationError('errors.engagement.surveyTexts');
  }
  const seen = new Set<string>();
  const questions: SurveyQuestion[] = input.questions.map((q) => {
    const choice = q.kind === 'single' || q.kind === 'multiple';
    const options = choice ? q.options : [];
    if (choice && (options.length < 2 || new Set(options).size !== options.length)) {
      throw new ValidationError('errors.engagement.surveyOptions');
    }
    let id = q.id ?? randomUUID().slice(0, 8);
    while (seen.has(id)) id = randomUUID().slice(0, 8);
    seen.add(id);
    return { id, kind: q.kind, prompt: q.prompt, options, required: q.required };
  });
  return { ...input, questions, groupAttributes: [...new Set(input.groupAttributes)] };
}

export async function surveyById(s: ScopedSession, id: string, lock = false): Promise<SurveyRow> {
  const query = s.tx
    .select()
    .from(engagementSurveys)
    .where(and(eq(engagementSurveys.orgId, s.actor.orgId), eq(engagementSurveys.id, id)));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

/** Where a survey stands on a date, whether or not the worker has caught up. */
export function statusOn(survey: SurveyRow, today: string): SurveyRow['status'] {
  if (survey.status === 'scheduled' && survey.opensOn <= today) {
    return survey.closesOn < today ? 'closed' : 'open';
  }
  if (survey.status === 'open' && survey.closesOn < today) return 'closed';
  return survey.status;
}

/** Writes what the calendar has already decided. Closing is final. */
export async function settleSurvey(
  s: ScopedSession,
  survey: SurveyRow,
  today: string,
): Promise<SurveyRow> {
  const status = statusOn(survey, today);
  if (status === survey.status) return survey;
  const [row] = await s.tx
    .update(engagementSurveys)
    .set({ status, closedOn: status === 'closed' ? addDays(survey.closesOn, 1) : null })
    .where(eq(engagementSurveys.id, survey.id))
    .returning();
  return row!;
}

export async function createSurvey(s: ScopedSession, raw: SurveyInput): Promise<{ id: string }> {
  requireOrgWide(s.actor, 'engagement.survey.manage');
  const input = parseSurvey(raw);
  const settings = await loadSettings(s);
  const id = randomUUID();
  await s.tx.insert(engagementSurveys).values({
    ...input,
    id,
    orgId: s.actor.orgId,
    seriesId: id,
    minGroupSize: settings.minGroupSize,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  });
  await s.audit({
    action: 'engagement.survey.create',
    entityType: AUDIT_SURVEY,
    entityId: id,
    metadata: { title: input.title, anonymous: input.anonymous },
  });
  return { id };
}

export async function updateSurvey(
  s: ScopedSession,
  id: string,
  raw: SurveyInput,
): Promise<{ id: string }> {
  requireOrgWide(s.actor, 'engagement.survey.manage');
  const input = parseSurvey(raw);
  const survey = await surveyById(s, id, true);
  if (survey.status !== 'draft') throw new ConflictError('errors.engagement.surveyPublished');
  await s.tx
    .update(engagementSurveys)
    .set({ ...input, updatedBy: s.actor.userId })
    .where(eq(engagementSurveys.id, id));
  return { id };
}

/** Tells the audience of an open survey, once: recorded on the survey. */
export async function announceSurvey(
  s: ScopedSession,
  survey: SurveyRow,
  everyone: Map<string, Person>,
  today: string,
): Promise<void> {
  await s.tx
    .update(engagementSurveys)
    .set({ announcedOn: today })
    .where(eq(engagementSurveys.id, survey.id));
  await tell(
    s,
    engagementEvents.surveyOpened,
    peopleIn(everyone, survey.audience).map((p) => p.userId),
    { survey: survey.title, due: survey.closesOn },
    LINKS.survey(survey.id),
  );
}

/** Freezes the questions, the audience and the smallest group, and opens or schedules the survey. */
export async function publishSurvey(
  s: ScopedSession,
  id: string,
): Promise<{ status: 'open' | 'scheduled' }> {
  requireOrgWide(s.actor, 'engagement.survey.manage');
  const survey = await surveyById(s, id, true);
  if (survey.status !== 'draft') throw new ConflictError('errors.engagement.surveyPublished');
  const today = await orgToday(s);
  if (survey.closesOn < today) throw new ValidationError('errors.engagement.surveyDates');
  const settings = await loadSettings(s);
  const everyone = await peopleOn(s, today);
  const size = peopleIn(everyone, survey.audience).length;
  if (size === 0 || (survey.anonymous && size < settings.minGroupSize)) {
    throw new ValidationError('errors.engagement.audienceTooSmall');
  }
  const status = survey.opensOn <= today ? 'open' : 'scheduled';
  const [published] = await s.tx
    .update(engagementSurveys)
    .set({
      status,
      minGroupSize: settings.minGroupSize,
      // The first count is the next night's.
      countedOn: status === 'open' ? today : null,
      updatedBy: s.actor.userId,
    })
    .where(eq(engagementSurveys.id, id))
    .returning();
  await s.audit({
    action: 'engagement.survey.publish',
    entityType: AUDIT_SURVEY,
    entityId: id,
    metadata: {
      anonymous: survey.anonymous,
      minGroupSize: settings.minGroupSize,
      groupAttributes: survey.groupAttributes,
    },
  });
  if (status === 'open') await announceSurvey(s, published!, everyone, today);
  return { status };
}

/** Closes a survey before its date. It cannot be opened again. */
export async function closeSurvey(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s.actor, 'engagement.survey.manage');
  const survey = await surveyById(s, id, true);
  const today = await orgToday(s);
  if (survey.status === 'draft' || statusOn(survey, today) === 'closed') {
    throw new ConflictError('errors.engagement.surveyNotOpen');
  }
  await s.tx
    .update(engagementSurveys)
    .set({ status: 'closed', closedOn: today, updatedBy: s.actor.userId })
    .where(eq(engagementSurveys.id, id));
  await s.audit({ action: 'engagement.survey.close', entityType: AUDIT_SURVEY, entityId: id });
}

export async function stopRepeating(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s.actor, 'engagement.survey.manage');
  const survey = await surveyById(s, id, true);
  await s.tx
    .update(engagementSurveys)
    .set({ repeats: 'none', updatedBy: s.actor.userId })
    .where(
      and(
        eq(engagementSurveys.orgId, s.actor.orgId),
        eq(engagementSurveys.seriesId, survey.seriesId),
      ),
    );
  await s.audit({
    action: 'engagement.survey.stop_repeating',
    entityType: AUDIT_SURVEY,
    entityId: id,
  });
}

async function namedCount(s: ScopedSession, surveyId: string): Promise<number> {
  return (await namedAnswerers(s, surveyId)).size;
}

async function anonymousCount(s: ScopedSession, surveyId: string): Promise<number> {
  const [row] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(engagementSurveyResponses)
    .where(eq(engagementSurveyResponses.surveyId, surveyId));
  return row?.n ?? 0;
}

/**
 * For the worker: how many had answered an open anonymous survey, taken once a day and not on the
 * day it opens. A number that moved as people answered could be read beside who was signed in.
 */
export async function countAnswers(s: ScopedSession, survey: SurveyRow, today: string) {
  if (!survey.anonymous || survey.opensOn >= today || survey.countedOn === today) return;
  await s.tx
    .update(engagementSurveys)
    .set({ answeredCount: await anonymousCount(s, survey.id), countedOn: today })
    .where(eq(engagementSurveys.id, survey.id));
}

/**
 * How many have answered. A closed survey carries its final number; an open anonymous one the last
 * night's, or none yet; a named one is counted as asked, its names being shown anyway.
 */
async function answeredOf(s: ScopedSession, survey: SurveyRow): Promise<number | null> {
  if (survey.status === 'closed' || survey.anonymous) return survey.answeredCount;
  return namedCount(s, survey.id);
}

export interface SurveyListItem {
  id: string;
  seriesId: string;
  occurrence: number;
  title: string;
  anonymous: boolean;
  status: SurveyRow['status'];
  opensOn: string;
  closesOn: string;
  repeats: Repeats;
  /** Null: not yet counted (an anonymous survey is counted each night). */
  answered: number | null;
  invited: number;
}

function requireDesk(s: ScopedSession) {
  if (
    !holdsOrgWide(s.actor, 'engagement.survey.manage') &&
    !holdsOrgWide(s.actor, 'engagement.survey.results')
  ) {
    throw new AccessDeniedError();
  }
}

export async function listSurveys(s: ScopedSession): Promise<SurveyListItem[]> {
  requireDesk(s);
  const today = await orgToday(s);
  const rows = await s.tx
    .select()
    .from(engagementSurveys)
    .where(eq(engagementSurveys.orgId, s.actor.orgId))
    .orderBy(desc(engagementSurveys.opensOn), asc(engagementSurveys.title));
  const everyone = await peopleOn(s, today);
  const answered = new Map<string, number | null>();
  for (const r of rows) answered.set(r.id, await answeredOf(s, r));
  return rows.map((r) => ({
    id: r.id,
    seriesId: r.seriesId,
    occurrence: r.occurrence,
    title: r.title,
    anonymous: r.anonymous,
    status: statusOn(r, today),
    opensOn: r.opensOn,
    closesOn: r.closesOn,
    repeats: r.repeats as Repeats,
    answered: answered.get(r.id) ?? null,
    invited: peopleIn(everyone, r.audience).length,
  }));
}

/** One survey as its author sees it (the builder). */
export async function getSurvey(s: ScopedSession, id: string): Promise<SurveyRow> {
  requireOrgWide(s.actor, 'engagement.survey.manage');
  return surveyById(s, id);
}

/** Who has answered a named survey, whose answers carry their names anyway. For its reminders. */
export async function namedAnswerers(s: ScopedSession, surveyId: string): Promise<Set<string>> {
  const rows = await s.tx
    .select({ personId: engagementSurveyNamedResponses.personId })
    .from(engagementSurveyNamedResponses)
    .where(eq(engagementSurveyNamedResponses.surveyId, surveyId));
  return new Set(rows.map((r) => r.personId));
}

/**
 * Whether one person has answered: to refuse a second answer and to say "answered" to them. The only
 * read of the list of who answered an anonymous survey, and only ever for the person asking.
 */
async function hasAnswered(s: ScopedSession, survey: SurveyRow, personId: string) {
  return (await answeredAmong(s, personId, [survey.id])).has(survey.id);
}

export interface MySurvey {
  id: string;
  title: string;
  anonymous: boolean;
  closesOn: string;
  questions: number;
  answered: boolean;
}

/** Which of these surveys one person has answered, in two reads however many there are. */
async function answeredAmong(s: ScopedSession, personId: string, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const anonymous = await s.tx
    .select({ surveyId: engagementSurveyParticipations.surveyId })
    .from(engagementSurveyParticipations)
    .where(
      and(
        eq(engagementSurveyParticipations.personId, personId),
        inArray(engagementSurveyParticipations.surveyId, ids),
      ),
    );
  const named = await s.tx
    .select({ surveyId: engagementSurveyNamedResponses.surveyId })
    .from(engagementSurveyNamedResponses)
    .where(
      and(
        eq(engagementSurveyNamedResponses.personId, personId),
        inArray(engagementSurveyNamedResponses.surveyId, ids),
      ),
    );
  return new Set([...anonymous, ...named].map((r) => r.surveyId));
}

/** The open surveys that ask the signed-in person. */
export async function mySurveys(s: ScopedSession): Promise<MySurvey[]> {
  requirePermission(s.actor, 'engagement.survey.answer');
  const today = await orgToday(s);
  const everyone = await peopleOn(s, today);
  const own = [...everyone.values()].find((p) => p.userId === s.actor.userId);
  if (!own) return [];
  const rows = await s.tx
    .select()
    .from(engagementSurveys)
    .where(
      and(
        eq(engagementSurveys.orgId, s.actor.orgId),
        inArray(engagementSurveys.status, ['open', 'scheduled']),
      ),
    )
    .orderBy(asc(engagementSurveys.closesOn), asc(engagementSurveys.title));
  const asking = rows.filter((r) => statusOn(r, today) === 'open' && inAudience(r.audience, own));
  const answered = await answeredAmong(
    s,
    own.personId,
    asking.map((r) => r.id),
  );
  return asking.map((r) => ({
    id: r.id,
    title: r.title,
    anonymous: r.anonymous,
    closesOn: r.closesOn,
    questions: r.questions.length,
    answered: answered.has(r.id),
  }));
}

export interface SurveyForm {
  id: string;
  title: string;
  intro: string;
  anonymous: boolean;
  closesOn: string;
  minGroupSize: number;
  answered: boolean;
  questions: SurveyQuestion[];
  /** What will be kept with the answer about the person's group, in words; null = not kept. */
  kept: { attribute: GroupAttribute; value: string | null }[];
}

/** The survey asked of me, or NotFound: not published, closed or not for me look the same. */
async function askedOfMe(s: ScopedSession, id: string, lock: boolean) {
  requirePermission(s.actor, 'engagement.survey.answer');
  const today = await orgToday(s);
  const everyone = await peopleOn(s, today);
  const own = await me(s, everyone);
  let survey = await surveyById(s, id, lock);
  if (statusOn(survey, today) !== 'open' || !inAudience(survey.audience, own)) {
    throw new NotFoundError('errors.engagement.surveyNotOpen');
  }
  if (lock) survey = await settleSurvey(s, survey, today);
  return { survey, own, everyone, today };
}

async function groupsFor(
  s: ScopedSession,
  survey: SurveyRow,
  own: Person,
  everyone: Map<string, Person>,
): Promise<Record<string, string | null>> {
  const settings = await loadSettings(s);
  const attributes = survey.groupAttributes as GroupAttribute[];
  // A named answer is the person's own anyway; an anonymous one keeps no small group.
  return storedGroups(
    attributes,
    own,
    peopleIn(everyone, survey.audience),
    settings,
    survey.opensOn,
    survey.anonymous ? survey.minGroupSize : 1,
  );
}

async function groupLabels(s: ScopedSession) {
  const names = await placeNames(s);
  return {
    department: Object.fromEntries(names.departments.map((d) => [d.id, d.name])),
    location: Object.fromEntries(names.locations.map((l) => [l.id, l.name])),
  } as Record<string, Record<string, string>>;
}

export async function surveyForm(s: ScopedSession, id: string): Promise<SurveyForm> {
  const { survey, own, everyone } = await askedOfMe(s, id, false);
  const groups = await groupsFor(s, survey, own, everyone);
  const labels = await groupLabels(s);
  return {
    id: survey.id,
    title: survey.title,
    intro: survey.intro,
    anonymous: survey.anonymous,
    closesOn: survey.closesOn,
    minGroupSize: survey.minGroupSize,
    answered: await hasAnswered(s, survey, own.personId),
    questions: survey.questions,
    kept: (survey.groupAttributes as GroupAttribute[]).map((attribute) => {
      const value = groups[attribute] ?? null;
      return { attribute, value: value === null ? null : (labels[attribute]?.[value] ?? value) };
    }),
  };
}

export const submitInput = z.strictObject({
  surveyId: z.uuid(),
  answers: z.record(z.string().max(40), z.unknown()),
});

/**
 * Takes the signed-in person's answer. For an anonymous survey nothing else is written: no audit
 * entry, notice or job, and a database failure is replaced before anything can log it with the
 * person or the answer in it.
 */
export async function submitSurvey(
  s: ScopedSession,
  raw: z.input<typeof submitInput>,
): Promise<void> {
  const parsed = submitInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.answers');
  try {
    const { survey, own, everyone, today } = await askedOfMe(s, parsed.data.surveyId, true);
    if (await hasAnswered(s, survey, own.personId)) {
      throw new ConflictError('errors.engagement.alreadyAnswered');
    }
    const answers = cleanAnswers(survey.questions, parsed.data.answers);
    if (!answers) throw new ValidationError('errors.engagement.answers');
    const answer: ResultAnswer = { answers, groups: await groupsFor(s, survey, own, everyone) };
    if (survey.anonymous) {
      await addAnonymousAnswer(s, survey, own.personId, answer);
    } else {
      await s.tx.insert(engagementSurveyNamedResponses).values({
        orgId: s.actor.orgId,
        surveyId: survey.id,
        personId: own.personId,
        payloadEnc: await seal(
          s.actor.orgId,
          survey.id,
          answer,
          answerSize(survey.questions),
          'named',
        ),
        answeredOn: today,
      });
    }
  } catch (error) {
    if (error instanceof DomainError) throw error;
    // No cause on purpose: a driver error carries the statement's parameters.
    throw new ConflictError('errors.engagement.notSaved');
  }
}

export interface SurveyResults {
  survey: {
    id: string;
    seriesId: string;
    occurrence: number;
    title: string;
    anonymous: boolean;
    status: SurveyRow['status'];
    minGroupSize: number;
    opensOn: string;
    closesOn: string;
    repeats: Repeats;
  };
  /** `open`: an anonymous survey says nothing while it can still be answered. */
  state: 'open' | 'too_few' | 'shown';
  answered: number | null;
  invited: number;
  questions: QuestionResult[];
  labels: Record<string, Record<string, string>>;
  /** The run before this one, for comparison: totals only. */
  previous: { id: string; closesOn: string; questions: QuestionResult[] } | null;
  /** Named surveys only. */
  named: { name: string; answers: ResultAnswer['answers'] }[] | null;
}

async function answersOf(s: ScopedSession, survey: SurveyRow) {
  if (survey.anonymous) return { answers: await anonymousAnswers(s, survey.id), named: null };
  const rows = await s.tx
    .select()
    .from(engagementSurveyNamedResponses)
    .where(eq(engagementSurveyNamedResponses.surveyId, survey.id));
  const names = await personNames(s);
  const named: { name: string; answers: ResultAnswer['answers'] }[] = [];
  const answers: ResultAnswer[] = [];
  for (const row of rows) {
    const answer = await unseal(s.actor.orgId, survey.id, row.payloadEnc, 'named');
    answers.push(answer);
    named.push({ name: names.get(row.personId) ?? '', answers: answer.answers });
  }
  named.sort((a, b) => a.name.localeCompare(b.name));
  return { answers, named };
}

/** The figures of one survey as they may be said, or the reason none are. */
async function figuresFor(s: ScopedSession, survey: SurveyRow, today: string) {
  const status = statusOn(survey, today);
  if (survey.anonymous && status !== 'closed') {
    return { state: 'open' as const, questions: [], named: null };
  }
  const n = survey.anonymous ? survey.minGroupSize : 0;
  const { answers, named } = await answersOf(s, survey);
  if (answers.length < n) return { state: 'too_few' as const, questions: [], named: null };
  return {
    state: 'shown' as const,
    questions: questionResults(survey.questions, answers, survey.groupAttributes, n),
    named,
  };
}

/** One survey's damaged answers are its own trouble: the caller goes on without them. */
function unreadable(error: unknown): null {
  if (error instanceof ConflictError && error.code === 'errors.engagement.answersDamaged') {
    return null;
  }
  throw error;
}

/** Totals without groups or written answers: what a comparison needs. */
const totalsOnly = (questions: QuestionResult[]): QuestionResult[] =>
  questions.map((q): QuestionResult => {
    if (q.kind === 'text') {
      return { id: q.id, kind: 'text', prompt: q.prompt, options: [], shown: false };
    }
    return q.shown ? { ...q, breakdowns: [] } : q;
  });

export async function surveyResults(s: ScopedSession, id: string): Promise<SurveyResults> {
  requireOrgWide(s.actor, 'engagement.survey.results');
  const today = await orgToday(s);
  let survey = await surveyById(s, id, true);
  if (survey.status === 'draft') throw new NotFoundError();
  // Reading the results of an anonymous survey closes it for good first.
  survey = await settleSurvey(s, survey, today);
  const figures = await figuresFor(s, survey, today);
  const everyone = await peopleOn(s, today);
  const answered = await answeredOf(s, survey);

  let previous: SurveyResults['previous'] = null;
  if (survey.occurrence > 1 && figures.state === 'shown') {
    const [before] = await s.tx
      .select()
      .from(engagementSurveys)
      .where(
        and(
          eq(engagementSurveys.orgId, s.actor.orgId),
          eq(engagementSurveys.seriesId, survey.seriesId),
          lt(engagementSurveys.occurrence, survey.occurrence),
        ),
      )
      .orderBy(desc(engagementSurveys.occurrence))
      .limit(1);
    if (before) {
      const then = await figuresFor(s, before, today).catch(unreadable);
      if (then && then.state === 'shown') {
        previous = {
          id: before.id,
          closesOn: before.closesOn,
          questions: totalsOnly(then.questions),
        };
      }
    }
  }
  return {
    survey: {
      id: survey.id,
      seriesId: survey.seriesId,
      occurrence: survey.occurrence,
      title: survey.title,
      anonymous: survey.anonymous,
      status: survey.status,
      minGroupSize: survey.minGroupSize,
      opensOn: survey.opensOn,
      closesOn: survey.closesOn,
      repeats: survey.repeats as Repeats,
    },
    answered,
    invited: peopleIn(everyone, survey.audience).length,
    labels: await groupLabels(s),
    previous,
    ...figures,
  };
}

export interface EnpsPoint {
  surveyId: string;
  title: string;
  closesOn: string;
  /** Null: this survey's stored answers cannot be read; the others are unaffected. */
  total: Enps | null;
  answered: number;
  departments: { name: string; enps: Enps; answered: number }[];
}

/**
 * The recommend question over time: every closed survey that asked it and may show it, oldest
 * first. A named survey is held to the same smallest group here as an anonymous one.
 */
export async function enpsTrend(s: ScopedSession): Promise<EnpsPoint[]> {
  requireOrgWide(s.actor, 'engagement.survey.results');
  const today = await orgToday(s);
  const rows = await s.tx
    .select()
    .from(engagementSurveys)
    .where(eq(engagementSurveys.orgId, s.actor.orgId))
    .orderBy(asc(engagementSurveys.closesOn), asc(engagementSurveys.title));
  const labels = await groupLabels(s);
  const out: EnpsPoint[] = [];
  for (const row of rows) {
    const question = row.questions.find((q) => q.kind === 'nps');
    if (!question || statusOn(row, today) !== 'closed') continue;
    // Closed for good before anything of it is read.
    const survey = await settleSurvey(s, await surveyById(s, row.id, true), today);
    const read = await answersOf(s, survey).catch(unreadable);
    if (!read) {
      out.push({
        surveyId: survey.id,
        title: survey.title,
        closesOn: survey.closesOn,
        total: null,
        answered: 0,
        departments: [],
      });
      continue;
    }
    const { answers } = read;
    // Over every breakdown the results page uses, not the department alone: two different
    // suppressions of the same answers could be subtracted from each other.
    const [result] = questionResults(
      [question],
      answers,
      survey.groupAttributes,
      survey.minGroupSize,
    );
    if (!result || result.kind === 'text' || !result.shown || !result.total.enps) continue;
    const departments = result.breakdowns.find((b) => b.attribute === 'department');
    out.push({
      surveyId: survey.id,
      title: survey.title,
      closesOn: survey.closesOn,
      answered: result.total.answered,
      total: result.total.enps,
      departments: (departments?.groups ?? []).map((g) => ({
        name: labels.department![g.value] ?? '',
        enps: g.figures.enps!,
        answered: g.figures.answered,
      })),
    });
  }
  return out;
}

/** For the worker: opens the next run of every repeating survey that is due, and returns how many. */
export async function openNextRuns(s: ScopedSession, today: string): Promise<number> {
  const rows = await s.tx
    .select()
    .from(engagementSurveys)
    .where(eq(engagementSurveys.orgId, s.actor.orgId))
    .orderBy(asc(engagementSurveys.seriesId), asc(engagementSurveys.occurrence));
  const first = new Map<string, SurveyRow>();
  const last = new Map<string, SurveyRow>();
  for (const row of rows) {
    if (!first.has(row.seriesId)) first.set(row.seriesId, row);
    last.set(row.seriesId, row);
  }
  let opened = 0;
  let everyone: Map<string, Person> | null = null;
  for (const [seriesId, latest] of last) {
    if (latest.repeats === 'none' || latest.status === 'draft') continue;
    const start = first.get(seriesId)!.opensOn;
    let occurrence = latest.occurrence;
    let opensOn = nextOpening(start, latest.repeats as Repeats, occurrence);
    if (!opensOn || opensOn > today) continue;
    // After a long stop of the worker, open only the latest due run, not every missed one.
    for (
      let later = nextOpening(start, latest.repeats as Repeats, occurrence + 1);
      later && later <= today;
      later = nextOpening(start, latest.repeats as Repeats, occurrence + 1)
    ) {
      occurrence += 1;
      opensOn = later;
    }
    const closesOn = addDays(opensOn, daysBetween(latest.opensOn, latest.closesOn));
    if (closesOn < today) continue;
    const [next] = await s.tx
      .insert(engagementSurveys)
      .values({
        orgId: latest.orgId,
        seriesId,
        occurrence: occurrence + 1,
        title: latest.title,
        intro: latest.intro,
        anonymous: latest.anonymous,
        groupAttributes: latest.groupAttributes,
        minGroupSize: latest.minGroupSize,
        audience: latest.audience,
        questions: latest.questions,
        status: 'open',
        countedOn: today,
        opensOn,
        closesOn,
        repeats: latest.repeats,
        createdBy: latest.createdBy,
      })
      .onConflictDoNothing()
      .returning();
    if (!next) continue;
    opened += 1;
    everyone ??= await peopleOn(s, today);
    await s.audit({
      action: 'engagement.survey.publish',
      entityType: AUDIT_SURVEY,
      entityId: next.id,
      metadata: { repeatedFrom: latest.id },
    });
    await announceSurvey(s, next, everyone, today);
  }
  return opened;
}
