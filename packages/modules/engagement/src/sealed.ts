import { eq, sql } from '@solarhr/db/orm';
import { engagementSurveyResponses } from '@solarhr/db';
import { getFieldCipher, type ScopedSession } from '@solarhr/core';
import type { ResultAnswer } from './pure/results';

/*
 * How an answer is kept. The answers and the group values are one sealed value, so no SQL, by any
 * role, can read what was said or which department said it. For an anonymous survey every new
 * answer rewrites all answers of the survey: fresh ciphertexts, fresh ids, random order, one
 * transaction id, together with the list of who has answered. Nothing is left that lines the one up
 * with the other, not even between two looks at the tables.
 */

const context = (orgId: string, surveyId: string) => ({
  orgId,
  purpose: `engagement_survey_responses.payload:${surveyId}`,
});

/** Plain text is padded to whole blocks, so its length says little about what was written. */
const BLOCK = 2048;

export async function seal(orgId: string, surveyId: string, answer: ResultAnswer): Promise<string> {
  const json = JSON.stringify({ a: answer.answers, g: answer.groups });
  const padded = json + ' '.repeat((BLOCK - (json.length % BLOCK)) % BLOCK);
  return getFieldCipher().encrypt(padded, context(orgId, surveyId));
}

export async function unseal(
  orgId: string,
  surveyId: string,
  envelope: string,
): Promise<ResultAnswer> {
  const plain = JSON.parse(await getFieldCipher().decrypt(envelope, context(orgId, surveyId))) as {
    a: ResultAnswer['answers'];
    g: ResultAnswer['groups'];
  };
  return { answers: plain.a, groups: plain.g };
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
  for (const row of rows) out.push(await unseal(s.actor.orgId, surveyId, row.payload));
  return out;
}

/**
 * Adds one anonymous answer. The caller holds the lock on the survey row. The database function is
 * the only thing that may write the answers and the list of who answered.
 */
export async function addAnonymousAnswer(
  s: ScopedSession,
  surveyId: string,
  personId: string,
  answer: ResultAnswer,
): Promise<void> {
  const all = [...(await anonymousAnswers(s, surveyId)), answer];
  const payloads: string[] = [];
  for (const each of all) payloads.push(await seal(s.actor.orgId, surveyId, each));
  await s.tx.execute(
    sql`select engagement_submit_anonymous(${surveyId}::uuid, ${personId}::uuid, array[${sql.join(
      payloads.map((p) => sql`${p}`),
      sql`, `,
    )}]::text[])`,
  );
}
