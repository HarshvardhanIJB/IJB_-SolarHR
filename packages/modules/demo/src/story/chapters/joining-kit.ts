import { and, eq, isNull } from '@solarhr/db/orm';
import { onboardingKits } from '@solarhr/db';
import { demoKitFile, importKit } from '@solarhr/module-onboarding';
import { HR_CHECKER, type Chapter } from './shared';

/*
 * The demo company's own joining kit: invented forms of every kind, so the forms screens, the
 * designer and a joiner's company forms show what they are for. After the joiners, who signed the
 * product's own declarations before the kit existed. A kit that is already there is left alone,
 * whoever wrote it.
 */

export const joiningKitChapter: Chapter = {
  key: 'joining-kit',
  dependsOn: [],
  order: ['joining forms added', 'joining forms kept'],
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
    // later run of it must still be able to. None prints a number in full either: each such mark is
    // an approval request, and the story keeps every approver's queue to a handful.
    const file = demoKitFile();
    for (const form of file.forms) {
      delete form.standsFor;
      for (const block of form.blocks) {
        if (block.kind === 'fields') for (const field of block.fields) delete field.full;
        if (block.kind === 'table') for (const column of block.columns) delete column.full;
      }
    }
    const { forms } = await ctx.as(HR_CHECKER, (s) => importKit(s, file));
    tally.add('joining forms added', forms);
  },
};
