import { and, eq, ne } from '@solarhr/db/orm';
import { bonusRuns } from '@solarhr/db';
import {
  approveBonusRun,
  computeBonusRun,
  createBonusRun,
  sendBonusRun,
} from '@solarhr/module-settlements';
import { timeline } from '../timeline';
import { PREPARER } from './pay';
import { HR, part, type Chapter } from './shared';

/*
 * The statutory bonus: one run per legal entity for the bonus year (April to March) in which the
 * story's pay begins, made on the first release after that year has ended (the product refuses a
 * year that has not ended), computed and sent by payroll, approved by HR, and paid with the regular
 * run of today's month (still a draft, so its rows are unpaid). Until then the chapter says when the
 * run will be made. The bonus year that ended before the story (2025-26) has no pay in the demo.
 */

export const bonusChapter: Chapter = {
  key: 'bonus',
  dependsOn: ['people', 'time'],
  order: ['bonus runs approved', 'bonus runs kept'],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    const startYear =
      Number(line.start.slice(5, 7)) >= 4
        ? Number(line.start.slice(0, 4))
        : Number(line.start.slice(0, 4)) - 1;
    const yearOf = `${startYear}-04-01`;
    const yearEnd = `${startYear + 1}-03-31`;
    if (ctx.today <= yearEnd) {
      tally.note(
        `the bonus year ${startYear}-${String(startYear + 1).slice(2)} ends on ${yearEnd}; the run is made on the first release after that`,
      );
      return;
    }
    const payMonth = `${line.current}-01`;
    for (const entity of line.entities) {
      await part(tally, `the bonus run of ${entity.code}`, async () => {
        const [existing] = await ctx.db
          .select({ id: bonusRuns.id, status: bonusRuns.status })
          .from(bonusRuns)
          .where(
            and(
              eq(bonusRuns.orgId, ctx.orgId),
              eq(bonusRuns.legalEntityId, entity.id),
              ne(bonusRuns.status, 'cancelled'),
            ),
          );
        if (existing && existing.status !== 'draft') {
          tally.add('bonus runs kept');
          return;
        }
        ctx.clock.pin(ctx.clock.now);
        const run =
          existing ??
          (await ctx.as(PREPARER, (s) =>
            createBonusRun(
              s,
              { legalEntityId: entity.id, yearOf, ratePercent: '8.33', exGratia: false, payMonth },
              { now: ctx.clock.now },
            ),
          ));
        await ctx.as(PREPARER, (s) =>
          computeBonusRun(s, { runId: run.id }, { now: ctx.clock.now }),
        );
        await ctx.as(PREPARER, (s) => sendBonusRun(s, { runId: run.id }));
        await ctx.as(HR, (s) => approveBonusRun(s, { runId: run.id }));
        tally.add('bonus runs approved');
      });
    }
  },
};
