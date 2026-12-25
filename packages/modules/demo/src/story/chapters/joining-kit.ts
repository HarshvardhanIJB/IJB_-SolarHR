import { and, asc, eq, isNull } from '@solarhr/db/orm';
import { onboardingKitReveals, onboardingKits } from '@solarhr/db';
import { demoKitFile, importKit, KIT_REVEAL_ENTITY } from '@solarhr/module-onboarding';
import { HR, HR_CHECKER, type Chapter } from './shared';

/*
 * The demo company's own joining kit: invented forms of every kind, so the forms screens, the
 * designer and a joiner's company forms show what they are for. After the joiners, who signed the
 * product's own declarations before the kit existed. A kit that is already there is left alone,
 * whoever wrote it.
 *
 * Each form that prints a sealed number in full asks a second person first. The HR administrator
 * has approved them, except one, which waits in that sign-in's approvals as the example.
 */

/** The form whose request is left waiting. */
const WAITING = 'SUN-F07';

export const joiningKitChapter: Chapter = {
  key: 'joining-kit',
  statementBudget: 370,
  dependsOn: [],
  order: [
    'joining forms added',
    'full numbers approved',
    'full numbers waiting',
    'joining forms kept',
  ],
  async run(ctx, tally) {
    const [kit] = await ctx.db
      .select({ id: onboardingKits.id })
      .from(onboardingKits)
      .where(and(eq(onboardingKits.orgId, ctx.orgId), isNull(onboardingKits.effectiveTo)));
    if (kit) {
      tally.add('joining forms kept');
      return;
    }
    // None stands for a statutory declaration here: the story's joiners sign the product's own, and a
    // later run of it must still be able to.
    const file = demoKitFile();
    for (const form of file.forms) delete form.standsFor;
    const { forms } = await ctx.as(HR_CHECKER, (s) => importKit(s, file));
    tally.add('joining forms added', forms);

    const asked = await ctx.db
      .select({ id: onboardingKitReveals.id, formCode: onboardingKitReveals.formCode })
      .from(onboardingKitReveals)
      .where(
        and(eq(onboardingKitReveals.orgId, ctx.orgId), eq(onboardingKitReveals.status, 'pending')),
      )
      .orderBy(asc(onboardingKitReveals.formCode));
    for (const request of asked) {
      if (request.formCode === WAITING) {
        tally.add('full numbers waiting');
        continue;
      }
      await ctx.approveAll(KIT_REVEAL_ENTITY, request.id, [HR], ctx.clock.now);
      tally.add('full numbers approved');
    }
  },
};
