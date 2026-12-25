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
 * Statutory filings: the provident fund return of each company for every closed month is
 * prepared, its file made, and the payment recorded with its challan by payroll and confirmed by
 * HR on the 12th of the next month (today, when that is still ahead), so the compliance calendar
 * shows this month's return done. Each release also makes the wage register of the projects and
 * Pune companies for last month (the month the registers screen opens on), from its locked run.
 * A return the product blocks (a missing number it names on the screen) is left blocked, with a
 * note: the story never works around the check.
 */

/** The product refused to prepare a return, for a reason it shows on the screen. */
class Blocked extends Error {}

async function obligation(ctx: StoryContext, legalEntityId: string, month: string) {
  return ctx.as(PREPARER, (s) =>
    openObligation(s, { legalEntityId, kind: 'pf', stateCode: null, periodFrom: `${month}-01` }),
  );
}

async function prepared(ctx: StoryContext, tally: Tally, obligationId: string) {
  const view = await ctx.as(PREPARER, (s) => getFiling(s, { obligationId }));
  if (view.status === 'open') {
    const result = await ctx.as(PREPARER, (s) => prepareFiling(s, { obligationId }));
    if (!result.ok) {
      if (result.reason === 'blocked') throw new Blocked('blocked');
      throw new Error(`the return could not be prepared (${result.reason})`);
    }
    await ctx.as(PREPARER, (s) => generateFile(s, { obligationId }));
    tally.add('returns prepared');
  }
  return ctx.as(PREPARER, (s) => getFiling(s, { obligationId }));
}

/** The return of one month, paid with its challan on the 12th of the next (or today, if sooner). */
async function file(
  ctx: StoryContext,
  tally: Tally,
  entity: { id: string; code: string },
  month: string,
) {
  const due = `${addMonths(month, 1)}-12`;
  const on = due < ctx.today ? due : ctx.today;
  const at = ctx.clock.at(on, '11:00');
  ctx.clock.pin(at < ctx.clock.now ? at : ctx.clock.now);
  const { obligationId } = await obligation(ctx, entity.id, month);
  const view = await prepared(ctx, tally, obligationId);
  const kinds = new Set(
    (
      await ctx.db
        .select({ kind: statutoryChallans.kind })
        .from(statutoryChallans)
        .where(
          and(
            eq(statutoryChallans.orgId, ctx.orgId),
            eq(statutoryChallans.obligationId, obligationId),
          ),
        )
    ).map((c) => c.kind),
  );
  if (kinds.has('filed') && kinds.has('paid')) {
    tally.add('returns kept');
    return;
  }
  const ref = `${entity.code}-${month.replace('-', '')}`;
  // A PF return is done when both are confirmed: the return filed (its acknowledgement) and the
  // amount paid (its challan). Payroll records each; HR confirms.
  if (!kinds.has('filed')) {
    const filed = await ctx.as(PREPARER, (s) =>
      recordChallan(s, {
        obligationId,
        kind: 'filed',
        eventDate: on,
        referenceNo: `ECR-DEMO-${ref}-01`,
      }),
    );
    await ctx.as(HR, (s) => confirmChallan(s, { challanId: filed.id }));
  }
  if (!kinds.has('paid')) {
    const paid = await ctx.as(PREPARER, (s) =>
      recordChallan(s, {
        obligationId,
        kind: 'paid',
        eventDate: on,
        referenceNo: `TRRN-DEMO-${ref}-01`,
        amount: view.dueAmount ?? undefined,
        bankReference: `UTR-DEMO-PF-${ref}`,
      }),
    );
    await ctx.as(HR, (s) => confirmChallan(s, { challanId: paid.id }));
  }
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
  statementBudget: 1650,
  dependsOn: ['pay'],
  order: ['returns filed', 'returns prepared', 'registers made'],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    for (const entity of line.entities) {
      for (const month of line.closed) {
        await part(tally, `the ${entity.code} provident fund return of ${month}`, async () => {
          try {
            await file(ctx, tally, entity, month);
          } catch (error) {
            if (!(error instanceof Blocked)) throw error;
            tally.note(`the ${entity.code} return of ${month} stays blocked as the screen says`);
          }
        });
      }
    }
    await part(tally, 'the registers of last month', () => registers(ctx, tally, line.entities));
  },
};
