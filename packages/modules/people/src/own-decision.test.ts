import type { ApprovalOutcomeContext } from '@solarhr/core';
import { describe, expect, it } from 'vitest';
import { refuseOwnDecision } from './own-decision';

/*
 * The last line behind the engine's subject rule. It must refuse the person's own decision and
 * never anyone else's: a refusal for another approver would leave a request nobody can finish
 * (for instance after the person had approved an earlier step, before the engine kept them out).
 */

/** A stand-in that answers "who is this person's login" and fails on any other question. */
const context = (actingUser: string): ApprovalOutcomeContext => {
  const tx = {
    select: () => ({ from: () => ({ where: async () => [{ userId: 'user-of-subject' }] }) }),
  };
  return {
    session: { actor: { userId: actingUser } },
    trusted: { actor: { orgId: 'org' }, tx },
    request: { id: 'request', round: 1 },
  } as unknown as ApprovalOutcomeContext;
};

describe('refusing a decision about oneself', () => {
  it('refuses the person the request is about', async () => {
    await expect(
      refuseOwnDecision(context('user-of-subject'), 'person', 'errors.x.ownDecision'),
    ).rejects.toMatchObject({ code: 'errors.x.ownDecision' });
  });

  it('lets every other approver finish, whatever happened at earlier steps', async () => {
    await expect(
      refuseOwnDecision(context('someone-else'), 'person', 'errors.x.ownDecision'),
    ).resolves.toBeUndefined();
  });
});
