import { ACCESS_CHANGE_ENTITY, proposeAccountAction } from '@solarhr/core';
import { and, eq } from '@solarhr/db/orm';
import { accessChanges } from '@solarhr/db';
import { part, type Chapter } from './shared';

/*
 * Access administration: the demo's logins were made when the demo was set up, and nobody has
 * changed anyone's access since, except once. Vikram (payroll) was left signed in on the site
 * office's shared computer; the administrator ended his sessions on every device, and because his
 * login can reveal salaries the change waited for a second person: the director approved it. His
 * own "Your access" page shows it, with who asked and who approved; every other sign-in's page
 * rightly says nothing has changed (sweep-allowed.ts).
 *
 * Once only: a later release finds the change by its reason and adds nothing. The sessions it ends
 * are those open when the story first runs with this chapter.
 */

/** Who asks for the change, who it is about, and the second person who approves it. */
const ASKED_BY = 'admin';
const ABOUT = 'payroll';
const APPROVER = 'director';
export const SIGN_OUT_REASON = 'Left signed in on the shared computer at the site office.';

export const accessChapter: Chapter = {
  key: 'access',
  statementBudget: 130,
  dependsOn: [],
  order: ['access changes approved', 'access changes kept'],
  async run(ctx, tally) {
    await part(tally, 'the sign-out everywhere of the payroll login', async () => {
      const userId = await ctx.userId(ABOUT);
      const [done] = await ctx.db
        .select({ id: accessChanges.id, status: accessChanges.status })
        .from(accessChanges)
        .where(
          and(
            eq(accessChanges.orgId, ctx.orgId),
            eq(accessChanges.targetUserId, userId),
            eq(accessChanges.kind, 'end_sessions'),
            eq(accessChanges.reason, SIGN_OUT_REASON),
          ),
        );
      if (done && done.status !== 'pending') {
        tally.add('access changes kept');
        return;
      }
      const changeId =
        done?.id ??
        (
          await ctx.as(ASKED_BY, (s) =>
            proposeAccountAction(s, { userId, action: 'end_sessions', reason: SIGN_OUT_REASON }),
          )
        ).changeId;
      // Access changes carry the real time they were made (not the story's clock), and so does
      // the second person's decision.
      const status = await ctx.approveAll(ACCESS_CHANGE_ENTITY, changeId, [APPROVER], new Date());
      if (status !== 'approved' && status !== 'none') throw new Error(`the change is ${status}`);
      tally.add('access changes approved');
    });
  },
};
