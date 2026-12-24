import { randomInt } from 'node:crypto';
import { eq, sql } from '@solarhr/db/orm';
import { engagementSurveyResponses } from '@solarhr/db';
import { ConflictError, getFieldCipher, type ScopedSession } from '@solarhr/core';
import { TEXT_LIMIT, type AskedQuestion } from './pure/questions';
import type { ResultAnswer } from './pure/results';

/*
 * How an answer is kept. The answers and the group values are one sealed value, so no SQL, by any
 * role, can read what was said or which department said it. For an anonymous survey every new
 * answer rewrites all answers of the survey: fresh ciphertexts, fresh ids, random order, one
 * transaction id, together with the list of who has answered. Nothing is left that lines the one up
 * with the other, not even between two looks at the tables.
 *
 * Every answer of a survey is sealed at the same length, whatever was written. Nothing but the
 * answers and their group values lives from one sealing to the next, and the set is put in random
 * order before it leaves the application: a line of a statement log, which shows a person beside the
 * set, does not show which of the set is theirs.
 *
 * Each answer of an anonymous set is sealed for that set: its generation, which is the number of
 * answers in it, goes into the authenticated data. The writer function takes only the old number
 * and one more, and nothing else can add or remove an answer, so a generation never comes round
 * again. Without the key no set can be made that opens: an answer copied, or an older sealing put
 * back, makes the survey unreadable, and says so.
 */

/** A named answer stands alone, beside its author's name; an anonymous one belongs to its set. */
export type SealedFor = 'named' | number;

const context = (orgId: string, surveyId: string, sealedFor: SealedFor) => ({
  orgId,
  purpose: `engagement_survey_responses.payload:${surveyId}:${sealedFor}`,
});

/** UTF-8 takes at most three bytes for each unit a text's length counts. */
const BYTES_PER_UNIT = 3;

/** The one length every answer to these questions is padded to, in bytes: the longest possible. */
export function answerSize(questions: readonly AskedQuestion[]): number {
  let size = 1024;
  for (const q of questions) {
    size += Buffer.byteLength(JSON.stringify(q.id)) + 8;
    size += q.kind === 'text' ? BYTES_PER_UNIT * TEXT_LIMIT : 4 + 3 * q.options.length;
  }
  return size;
}

export async function seal(
  orgId: string,
  surveyId: string,
  answer: ResultAnswer,
  size: number,
  sealedFor: SealedFor,
): Promise<string> {
  const json = JSON.stringify({ a: answer.answers, g: answer.groups });
  const length = Buffer.byteLength(json);
  // Never a longer one: its length alone would tell it apart.
  if (length > size) throw new ConflictError('errors.engagement.notSaved');
  return getFieldCipher().encrypt(
    json + ' '.repeat(size - length),
    context(orgId, surveyId, sealedFor),
  );
}

export async function unseal(
  orgId: string,
  surveyId: string,
  envelope: string,
  sealedFor: SealedFor,
): Promise<ResultAnswer> {
  try {
    const plain = JSON.parse(
      await getFieldCipher().decrypt(envelope, context(orgId, surveyId, sealedFor)),
    ) as { a: ResultAnswer['answers']; g: ResultAnswer['groups'] };
    return { answers: plain.a, groups: plain.g };
  } catch {
    // This survey's alone: the caller says so for it and carries on with the others.
    throw new ConflictError('errors.engagement.answersDamaged');
  }
}

/** All answers of an anonymous survey. The caller decides what of them may be said. */
export async function anonymousAnswers(
  s: ScopedSession,
  surveyId: string,
): Promise<ResultAnswer[]> {
  const rows = await s.tx
    .select({ payload: engagementSurveyResponses.payloadEnc })
    .from(engagementSurveyResponses)
    .where(eq(engagementSurveyResponses.surveyId, surveyId));
  const out: ResultAnswer[] = [];
  // Every one must open as a member of a set of exactly this many.
  for (const row of rows) out.push(await unseal(s.actor.orgId, surveyId, row.payload, rows.length));
  return out;
}

/** A fresh order from the system's random source (Fisher and Yates). */
function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Adds one anonymous answer. The caller holds the lock on the survey row. The sealing happens here,
 * in the application, where the key is: it reads every answer, puts the old ones and the new one in
 * random order, seals each afresh, and hands the database function the whole new set, which only
 * swaps it in.
 */
export async function addAnonymousAnswer(
  s: ScopedSession,
  survey: { id: string; questions: readonly AskedQuestion[] },
  personId: string,
  answer: ResultAnswer,
): Promise<void> {
  const all = shuffled([...(await anonymousAnswers(s, survey.id)), answer]);
  const size = answerSize(survey.questions);
  const payloads: string[] = [];
  for (const each of all) {
    payloads.push(await seal(s.actor.orgId, survey.id, each, size, all.length));
  }
  await s.tx.execute(
    sql`select engagement_submit_anonymous(${survey.id}::uuid, ${personId}::uuid, array[${sql.join(
      payloads.map((p) => sql`${p}`),
      sql`, `,
    )}]::text[])`,
  );
}
