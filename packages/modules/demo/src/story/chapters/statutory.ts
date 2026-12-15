import { and, eq } from '@solarhr/db/orm';
import { statutoryChallans, statutoryRegisterFiles } from '@solarhr/db';
import {
  confirmChallan,
  generateFile,
  getFiling,
  openObligation,
  prepareFiling,
  recordChallan,
  requestRegister,
} from '@solarhr/module-statutory';
import { addMonths } from '../clock';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { realTimeStore } from './joiners';
import { PREPARER } from './pay';
import { HR, part, type Chapter } from './shared';

/*
 * Statutory filings: the provident fund return of the projects company for every closed month is
 * prepared, its file made, and the payment recorded with its challan by payroll and confirmed by
 * HR on the 12th of the next month (today, when that is still ahead), so the compliance calendar
 * shows this month's return done. Each release also makes the wage register of the projects and
 * Pune companies for last month (the month the registers screen opens on), from its locked run.
 * (The Pune company's return waits on a UAN that the core seed's HR executive has not given: the
 * screens show that block by name, as the product does.)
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

/** The return of one month, paid with its challan on the 12th of the next (or today, if sooner). */
async function file(ctx: StoryContext, tally: Tally, legalEntityId: string, month: string) {
  const due = `${addMonths(month, 1)}-12`;
  const on = due < ctx.today ? due : ctx.today;
  const at = ctx.clock.at(on, '11:00');
  ctx.clock.pin(at < ctx.clock.now ? at : ctx.clock.now);
  const { obligationId } = await obligation(ctx, legalEntityId, month);
  const view = await prepared(ctx, tally, obligationId);
  const [challan] = await ctx.db
    .select({ id: statutoryChallans.id })
    .from(statutoryChallans)
    .where(
      and(
        eq(statutoryChallans.orgId, ctx.orgId),
        eq(statutoryChallans.obligationId, obligationId),
      ),
    );
  if (challan) {
    tally.add('returns kept');
    return;
  }
  const recorded = await ctx.as(PREPARER, (s) =>
    recordChallan(s, {
      obligationId,
      kind: 'paid',
      eventDate: on,
      referenceNo: `TRRN-DEMO-${month.replace('-', '')}-01`,
      amount: view.dueAmount ?? undefined,
      bankReference: `UTR-DEMO-PF-${month.replace('-', '')}`,
    }),
  );
  await ctx.as(HR, (s) => confirmChallan(s, { challanId: recorded.id }));
  tally.add('returns filed');
}

/** Last month's wage register of each company, made once from its locked run. */
async function registers(
  ctx: StoryContext,
  tally: Tally,
  entities: { id: string; code: string }[],
) {
  const month = `${addMonths(ctx.clock.month, -1)}-01`;
  for (const entity of entities) {
    const [made] = await ctx.db
      .select({ id: statutoryRegisterFiles.id })
      .from(statutoryRegisterFiles)
      .where(
        and(
          eq(statutoryRegisterFiles.orgId, ctx.orgId),
          eq(statutoryRegisterFiles.legalEntityId, entity.id),
          eq(statutoryRegisterFiles.month, month),
        ),
      );
    if (made) continue;
    try {
      ctx.clock.pin(ctx.clock.now);
      await ctx.as(PREPARER, (s) =>
        requestRegister(
          s,
          { legalEntityId: entity.id, month, kind: 'wage', format: 'xlsx' },
          { store: realTimeStore() },
        ),
      );
      tally.add('registers made');
    } catch (error) {
      // A month whose run is not locked yet has nothing stored to make a register from.
      if ((error as { code?: string }).code !== 'errors.statutory.noRuns') throw error;
      tally.note(`the ${entity.code} register of ${month.slice(0, 7)} waits for its run to lock`);
    }
  }
}

export const statutoryChapter: Chapter = {
  key: 'statutory',
  dependsOn: ['pay'],
  order: ['returns filed', 'returns prepared', 'registers made'],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    const entity = line.entities.find((e) => e.code === ENTITY);
    if (!entity) {
      tally.skip(`the ${ENTITY} legal entity is not there`);
      return;
    }
    for (const month of line.closed) {
      await part(tally, `the provident fund return of ${month}`, () =>
        file(ctx, tally, entity.id, month),
      );
    }
    await part(tally, 'the registers of last month', () => registers(ctx, tally, line.entities));
  },
};
