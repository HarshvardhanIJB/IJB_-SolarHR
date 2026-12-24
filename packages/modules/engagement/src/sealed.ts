import { randomUUID } from 'node:crypto';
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
 * Every answer of a survey is sealed at the same length, whatever was written, and carries a key of
 * its own inside, so that an answer copied over another is noticed.
 */

const context = (orgId: string, surveyId: string) => ({
  orgId,
  purpose: `engagement_survey_responses.payload:${surveyId}`,
});

/** An answer as kept: its own key stays with it through every re-sealing. */
export type KeptAnswer = ResultAnswer & { key: string };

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
  answer: KeptAnswer,
  size: number,
): Promise<string> {
  const json = JSON.stringify({ k: answer.key, a: answer.answers, g: answer.groups });
  const length = Buffer.byteLength(json);
  // Never a longer one: its length alone would tell it apart.
  if (length > size) throw new ConflictError('errors.engagement.notSaved');
  return getFieldCipher().encrypt(json + ' '.repeat(size - length), context(orgId, surveyId));
}

export async function unseal(
  orgId: string,
  surveyId: string,
  envelope: string,
): Promise<KeptAnswer> {
  const plain = JSON.parse(await getFieldCipher().decrypt(envelope, context(orgId, surveyId))) as {
    k: string;
    a: ResultAnswer['answers'];
    g: ResultAnswer['groups'];
  };
  return { key: plain.k, answers: plain.a, groups: plain.g };
}

/** All answers of an anonymous survey. The caller decides what of them may be said. */
export async function anonymousAnswers(s: ScopedSession, surveyId: string): Promise<KeptAnswer[]> {
  const rows = await s.tx
    .select({ payload: engagementSurveyResponses.payloadEnc })
    .from(engagementSurveyResponses)
    .where(eq(engagementSurveyResponses.surveyId, surveyId));
  const out: KeptAnswer[] = [];
  for (const row of rows) out.push(await unseal(s.actor.orgId, surveyId, row.payload));
  if (new Set(out.map((a) => a.key)).size !== out.length) {
    throw new ConflictError('errors.engagement.answersDamaged');
  }
  return out;
}

/**
 * Adds one anonymous answer. The caller holds the lock on the survey row. The sealing happens here,
 * in the application, where the key is: it reads every answer, seals each again, and hands the
 * database function the whole new set, which only swaps it in, in random order.
 */
export async function addAnonymousAnswer(
  s: ScopedSession,
  survey: { id: string; questions: readonly AskedQuestion[] },
  personId: string,
  answer: ResultAnswer,
): Promise<void> {
  const all = [...(await anonymousAnswers(s, survey.id)), { ...answer, key: randomUUID() }];
  const size = answerSize(survey.questions);
  const payloads: string[] = [];
  for (const each of all) payloads.push(await seal(s.actor.orgId, survey.id, each, size));
  await s.tx.execute(
    sql`select engagement_submit_anonymous(${survey.id}::uuid, ${personId}::uuid, array[${sql.join(
      payloads.map((p) => sql`${p}`),
      sql`, `,
    )}]::text[])`,
  );
}
