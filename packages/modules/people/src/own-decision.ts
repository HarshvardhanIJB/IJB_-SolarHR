import { and, eq } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { AccessDeniedError, type ApprovalOutcomeContext } from '@solarhr/core';

/*
 * The approval engine keeps the person a request is about out of it (assignment, inbox and
 * decision), from the `subjectId` in the request's facts. This is the last line behind it, in the
 * modules whose approval changes pay, a post or money: it refuses that person's own decision and
 * nothing else, so it can never leave a request that nobody is able to finish.
 */

export async function refuseOwnDecision(
  context: ApprovalOutcomeContext,
  personId: string,
  code: string,
): Promise<void> {
  const { session, trusted } = context;
  const [person] = await trusted.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, trusted.actor.orgId), eq(people.id, personId)));
  if (person?.userId && person.userId === session.actor.userId) throw new AccessDeniedError(code);
}
