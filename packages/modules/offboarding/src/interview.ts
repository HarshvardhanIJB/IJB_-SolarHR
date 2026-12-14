import { z } from 'zod';
import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { exitCases, exitInterviews } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import {
  can,
  INTERVIEW_SEAL,
  myPersonId,
  orgToday,
  requireUser,
  sealJson,
  trustedSession,
  unsealJson,
} from './context';
import { requireInScope } from './cases';
import { caseRow, event, updateCase } from './load';
import { offboardingPermissions as p } from './permissions';
import { policyOn } from './policy';
import { answersProblem, type InterviewQuestion } from './pure/policy';
import { shownToPerson } from './pure/stages';
import { REHIRE_STATUSES } from '@solarhr/db';

/*
 * The exit interview and rehire eligibility (OFF-06). Questions come from the policy pack; the
 * person answers before leaving, or HR records the answers for them and the record says so. Answers
 * are sealed and read only by the person and holders of `offboarding.interview.read` in scope (never
 * the manager, never in a list). Rehire eligibility is HR's, under its own permission, and never
 * shown to the person.
 */

interface Sealed {
  questions: InterviewQuestion[];
  answers: Record<string, string>;
}

export interface InterviewView {
  questions: InterviewQuestion[];
  /** Null when not answered yet, or when the reader may not read the answers. */
  answers: Record<string, string> | null;
  answered: boolean;
  onBehalf: boolean;
  /** The organisation's date the answers were given. */
  answeredOn: string | null;
  can: { answer: boolean; record: boolean; read: boolean };
}

async function interviewRow(s: ScopedSession, caseId: string) {
  const [row] = await trustedSession(s)
    .tx.select()
    .from(exitInterviews)
    .where(and(eq(exitInterviews.orgId, s.actor.orgId), eq(exitInterviews.caseId, caseId)));
  return row ?? null;
}

async function inScope(
  s: ScopedSession,
  row: Awaited<ReturnType<typeof caseRow>>,
  permission: string,
) {
  try {
    await requireInScope(s, row, permission);
    return true;
  } catch {
    return false;
  }
}

/** The interview of a case for its person or an HR reader (refused to anyone else). */
export async function interviewFor(s: ScopedSession, caseId: string): Promise<InterviewView> {
  requireUser(s);
  const row = await caseRow(s, caseId);
  const own = (await myPersonId(s)) === row.personId;
  // Nobody is interviewed after a death.
  if (row.reason === 'death' || (own && !shownToPerson(row))) throw new NotFoundError();
  const read = own || (await inScope(s, row, p['offboarding.interview.read']));
  const record = !own && (await inScope(s, row, p['offboarding.interview.record']));
  if (!read && !record) throw new NotFoundError();
  const stored = await interviewRow(s, caseId);
  const open = ['approved', 'left'].includes(row.stage);
  let questions: InterviewQuestion[];
  let answers: Record<string, string> | null = null;
  if (stored) {
    const sealed = await unsealJson<Sealed>(s, INTERVIEW_SEAL, stored.answersEnc);
    questions = sealed.questions;
    if (read) {
      answers = sealed.answers;
      if (!own)
        await s.audit({
          action: 'offboarding.interview.read',
          entityType: AUDIT.case,
          entityId: row.id,
        });
    }
  } else {
    questions = (await policyOn(s, await orgToday(s.tx, s.actor.orgId))).questions;
  }
  return {
    questions,
    answers,
    answered: stored !== null,
    onBehalf: stored?.onBehalf ?? false,
    answeredOn: stored ? await orgToday(s.tx, s.actor.orgId, stored.createdAt) : null,
    can: {
      answer: own && open && !stored && can(s, p['offboarding.exit.own']),
      record: record && open && !stored,
      read,
    },
  };
}

export const answerInput = z.object({
  caseId: z.uuid(),
  answers: z.record(z.string().max(40), z.string().max(2000)),
});

/** The person answers, or HR records the answers for them (once). */
export async function submitInterview(
  s: ScopedSession,
  raw: z.input<typeof answerInput>,
): Promise<void> {
  const input = answerInput.parse(raw);
  const userId = requireUser(s);
  const row = await caseRow(s, input.caseId, { lock: true });
  if (row.reason === 'death') throw new NotFoundError();
  const own = (await myPersonId(s)) === row.personId;
  if (own) {
    if (!can(s, p['offboarding.exit.own']) || !shownToPerson(row)) throw new NotFoundError();
  } else {
    await requireInScope(s, row, p['offboarding.interview.record']);
  }
  if (!['approved', 'left'].includes(row.stage))
    throw new ConflictError('errors.offboarding.notApproved');
  if (await interviewRow(s, row.id)) throw new ConflictError('errors.offboarding.interviewDone');
  const policy = await policyOn(s, await orgToday(s.tx, s.actor.orgId));
  const answers = Object.fromEntries(Object.entries(input.answers).map(([k, v]) => [k, v.trim()]));
  const problem = answersProblem(policy.questions, answers);
  if (problem) throw new ValidationError(`errors.offboarding.${problem}`);
  await trustedSession(s)
    .tx.insert(exitInterviews)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      answersEnc: await sealJson(s, INTERVIEW_SEAL, {
        questions: policy.questions,
        answers,
      } satisfies Sealed),
      questionsVersion: policy.versionId,
      recordedBy: userId,
      onBehalf: !own,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    });
  await event(s, row, own ? 'interview_answered' : 'interview_recorded');
  await s.audit({
    action: own ? 'offboarding.interview.answered' : 'offboarding.interview.recorded',
    entityType: AUDIT.case,
    entityId: row.id,
  });
}

// ---------------------------------------------------------------------------------------------
// Rehire eligibility

export const rehireInput = z.object({
  caseId: z.uuid(),
  status: z.enum(REHIRE_STATUSES),
  reason: z.string().trim().min(3).max(500),
});

export async function setRehire(s: ScopedSession, raw: z.input<typeof rehireInput>): Promise<void> {
  const input = rehireInput.parse(raw);
  const userId = requireUser(s);
  const row = await caseRow(s, input.caseId, { lock: true });
  await requireInScope(s, row, p['offboarding.rehire.manage']);
  if ((await myPersonId(s)) === row.personId) throw new ConflictError('errors.offboarding.ownExit');
  if (!['approved', 'left'].includes(row.stage))
    throw new ConflictError('errors.offboarding.notApproved');
  await updateCase(s, row, {
    rehireStatus: input.status,
    rehireReason: input.reason,
    rehireBy: userId,
    rehireAt: new Date(),
  });
  await event(s, row, 'rehire_set', { restricted: true });
  await s.audit({
    action: 'offboarding.rehire.set',
    entityType: AUDIT.case,
    entityId: row.id,
    before: { status: row.rehireStatus },
    after: { status: input.status },
  });
}

/**
 * Whether a person may be hired again, from their latest exit (for the hiring modules). Needs
 * `offboarding.rehire.read` or `.manage` in a scope covering the person; null when they never left
 * or nobody decided.
 */
export async function rehireEligibility(
  s: ScopedSession,
  input: { personId: string },
): Promise<{ status: (typeof REHIRE_STATUSES)[number]; reason: string; decidedOn: string } | null> {
  if (!can(s, p['offboarding.rehire.read']) && !can(s, p['offboarding.rehire.manage']))
    throw new AccessDeniedError();
  // Nobody reads their own, whatever they hold.
  if ((await myPersonId(s)) === input.personId) throw new NotFoundError();
  const [row] = await trustedSession(s)
    .tx.select()
    .from(exitCases)
    .where(
      and(
        eq(exitCases.orgId, s.actor.orgId),
        eq(exitCases.personId, input.personId),
        inArray(exitCases.stage, ['approved', 'left']),
      ),
    )
    .orderBy(desc(exitCases.approvedLastDay))
    .limit(1);
  if (!row) return null;
  const ok =
    (await inScope(s, row, p['offboarding.rehire.read'])) ||
    (await inScope(s, row, p['offboarding.rehire.manage']));
  if (!ok) throw new NotFoundError();
  if (!row.rehireStatus || !row.rehireAt) return null;
  return {
    status: row.rehireStatus as (typeof REHIRE_STATUSES)[number],
    reason: row.rehireReason ?? '',
    // The organisation's date of the decision, never a UTC slice.
    decidedOn: await orgToday(s.tx, s.actor.orgId, row.rehireAt),
  };
}
