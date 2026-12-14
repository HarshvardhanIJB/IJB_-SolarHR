import { and, eq } from '@solarhr/db/orm';
import { statutoryChallans } from '@solarhr/db';
import {
  confirmChallan,
  generateFile,
  getFiling,
  openObligation,
  prepareFiling,
  recordChallan,
} from '@solarhr/module-statutory';
import { addMonths } from '../clock';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { PREPARER } from './pay';
import { HR_CHECKER, part, type Chapter } from './shared';

/*
 * Statutory filings for the paid months: the provident fund return of the projects company for the
 * oldest month is prepared, its file made, the payment recorded with its challan by payroll and
 * confirmed by HR; the next month's return is prepared and its file made but not yet filed, so the
 * compliance calendar shows something coming. (The Pune company's return waits on a UAN that the core
 * seed's HR executive has not given: the screens show that block by name, as the product does.)
 */

const ENTITY = 'DHP';

async function obligation(ctx: StoryContext, legalEntityId: string, month: string) {
  return ctx.as(PREPARER, (s) =>
    openObligation(s, { legalEntityId, kind: 'pf', stateCode: null, periodFrom: `${month}-01` }),
  );
}

async function prepared(ctx: StoryContext, tally: Tally, obligationId: string) {
  const view = await ctx.as(PREPARER, (s) => getFiling(s, { obligationId }));
  if (view.status === 'open') {
    const result = await ctx.as(PREPARER, (s) => prepareFiling(s, { obligationId }));
    if (!result.ok) throw new Error(`the return could not be prepared (${result.reason})`);
    await ctx.as(PREPARER, (s) => generateFile(s, { obligationId }));
    tally.add('returns prepared');
  }
  return ctx.as(PREPARER, (s) => getFiling(s, { obligationId }));
}

export const statutoryChapter: Chapter = {
  key: 'statutory',
  dependsOn: ['pay'],
  order: ['returns filed', 'returns prepared'],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    const entity = line.entities.find((e) => e.code === ENTITY);
    if (!entity) {
      tally.skip(`the ${ENTITY} legal entity is not there`);
      return;
    }
    const paid = line.closed.slice(0, -1);
    const [oldest, next] = [paid[0], paid[1]];
    if (oldest) {
      await part(tally, `the provident fund return of ${oldest}`, async () => {
        const at = ctx.clock.at(`${addMonths(oldest, 1)}-12`, '11:00');
        ctx.clock.pin(at < ctx.clock.now ? at : ctx.clock.now);
        const { obligationId } = await obligation(ctx, entity.id, oldest);
        const view = await prepared(ctx, tally, obligationId);
        const [challan] = await ctx.db
          .select({ id: statutoryChallans.id, status: statutoryChallans.status })
          .from(statutoryChallans)
          .where(
            and(
              eq(statutoryChallans.orgId, ctx.orgId),
              eq(statutoryChallans.obligationId, obligationId),
            ),
          );
        if (!challan) {
          const recorded = await ctx.as(PREPARER, (s) =>
            recordChallan(s, {
              obligationId,
              kind: 'paid',
              eventDate: `${addMonths(oldest, 1)}-12`,
              referenceNo: `TRRN-DEMO-${oldest.replace('-', '')}-01`,
              amount: view.dueAmount ?? undefined,
              bankReference: `UTR-DEMO-PF-${oldest.replace('-', '')}`,
            }),
          );
          await ctx.as(HR_CHECKER, (s) => confirmChallan(s, { challanId: recorded.id }));
          tally.add('returns filed');
        } else tally.add('returns kept');
      });
    }
    if (next) {
      await part(tally, `the provident fund return of ${next}`, async () => {
        ctx.clock.pin(ctx.clock.now);
        const { obligationId } = await obligation(ctx, entity.id, next);
        await prepared(ctx, tally, obligationId);
      });
    }
  },
};
