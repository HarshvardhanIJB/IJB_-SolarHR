import { and, eq } from '@solarhr/db/orm';
import { people, roleAssignments, roles } from '@solarhr/db';
import {
  openingTaxYear,
  openingWorkbook,
  overview,
  personRecord,
  recordNoEarlierPay,
  salaryOnRecord,
  submitBatch,
  templateRow,
  uploadFigures,
} from '@solarhr/module-opening-pay';
import { entitySpans, openingStandings } from '@solarhr/module-payroll-run';
import { CAST, LEAVER_KEY } from '../cast';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { part, personByName, type Chapter } from './shared';

/*
 * Pay and tax of months paid before the product, through the module's own services.
 *
 * The invented company's story starts part-way through a tax year, and no pay is recorded before it.
 * Before the first pay run, payroll states that there was none for everyone who was employed by then
 * (the runs would not work out their tax otherwise; a statement adds no figure, so no demo pay
 * changes). One payroll sign-in prepares and the other approves. Nobody prepares or approves their
 * own, so each payroll user's statement is prepared by the other and signed off by the director, who
 * holds the payroll role for that signature only.
 *
 * After pay, so that no run already made changes: figures for the person who has left are brought in
 * and approved (a second version on their record), and a correction for one other person is left
 * waiting: Vikram (payroll) holds it. A second run adds nothing.
 */

/** Arjun (payrollexec) prepares; Vikram (payroll) checks; the director signs off their own two. */
const PREPARER = 'payrollexec';
const CHECKER = 'payroll';
const THIRD = 'director';
const REASON = 'Demonstration data: nothing is recorded as paid before the story begins.';

async function statements(ctx: StoryContext, tally: Tally): Promise<void> {
  const line = await timeline(ctx);
  const everyone = await ctx.db
    .select({ id: people.id, userId: people.userId })
    .from(people)
    .where(eq(people.orgId, ctx.orgId));
  const missing = await ctx.as(PREPARER, async (s) => {
    const view = await overview(s);
    // The year of the story's first month, which is not today's on a release after the packs end.
    const year = await openingTaxYear(s, `${line.start}-01`);
    if (!year) return [];
    // Who the story's first pay month would hold back.
    const standings = await openingStandings(s, {
      personIds: everyone.map((p) => p.id),
      taxYear: year,
      runMonth: line.start,
    });
    const waiting = new Set(
      view.people.filter((p) => p.state === 'waiting').map((p) => p.personId),
    );
    return [...standings]
      .filter(([id, o]) => o.standing.state === 'missing' && !waiting.has(id))
      .map(([id]) => id);
  });
  const ownOf = async (key: string) => {
    const userId = await ctx.userId(key);
    return new Set(everyone.filter((p) => p.userId === userId).map((p) => p.id));
  };
  const preparerOwn = await ownOf(PREPARER);
  const checkerOwn = await ownOf(CHECKER);
  for (const [maker, approver, ids] of [
    [PREPARER, CHECKER, missing.filter((id) => !preparerOwn.has(id) && !checkerOwn.has(id))],
    [CHECKER, THIRD, missing.filter((id) => preparerOwn.has(id))],
    [PREPARER, THIRD, missing.filter((id) => checkerOwn.has(id))],
  ] as const) {
    if (ids.length === 0) continue;
    await part(tally, 'statements of no earlier pay', async () => {
      const takeBack = approver === THIRD ? await lendPayrollRole(ctx, approver, line.start) : null;
      try {
        const made = await ctx.as(maker, (s) =>
          recordNoEarlierPay(s, { personIds: ids, reason: REASON, before: line.start }),
        );
        await ctx.approve(made.approvalRequestId, approver, new Date());
        tally.add('people stated as paid nothing earlier', ids.length);
      } finally {
        await takeBack?.();
      }
    });
  }
}

/** Gives a login the payroll role, and returns what takes it away again. */
async function lendPayrollRole(
  ctx: StoryContext,
  key: string,
  month: string,
): Promise<() => Promise<void>> {
  const [role] = await ctx.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, ctx.orgId), eq(roles.key, 'payroll')));
  const [lent] = await ctx.db
    .insert(roleAssignments)
    .values({
      orgId: ctx.orgId,
      userId: await ctx.userId(key),
      roleId: role!.id,
      scopeType: 'all',
      effectiveFrom: `${month}-01`,
    })
    .returning({ id: roleAssignments.id });
  ctx.forgetActors();
  return async () => {
    await ctx.db.delete(roleAssignments).where(eq(roleAssignments.id, lent!.id));
    ctx.forgetActors();
  };
}

export const openingChapter: Chapter = {
  key: 'opening',
  dependsOn: ['people'],
  order: ['people stated as paid nothing earlier'],
  run: statements,
};

/** The person whose correction waits for Vikram. */
const WAITING = 'Imran Demo-Qureshi';

/** Brings in the months from the start of the tax year to the story's first month, for one person. */
async function bring(
  ctx: StoryContext,
  tally: Tally,
  name: string,
  approve: boolean,
): Promise<void> {
  const line = await timeline(ctx);
  const person = await personByName(ctx, name);
  if (!person) return;
  const made = await ctx.as(PREPARER, async (s) => {
    const view = await overview(s);
    const row = view.people.find((p) => p.personId === person.personId);
    if (!view.taxYear || !row?.employeeCode) return null;
    // Figures brought in (or waiting) on an earlier release are not added twice. A statement is no
    // figure: these replace it, as the person's second version.
    const onFile = await personRecord(s, person.personId);
    if (onFile.versions.some((v) => v.kind === 'figures' && v.taxYear === view.taxYear))
      return null;
    const year = await openingTaxYear(s);
    if (!year) return null;
    const spans = (await entitySpans(s, [person.personId])).get(person.personId) ?? [];
    const months: string[] = [];
    for (let month = year.start.slice(0, 7); month < line.start; month = nextMonth(month))
      // Every month employed on any day of it, as the statement before it counted them.
      if (spans.some((x) => x.from <= `${month}-31` && (!x.to || x.to >= `${month}-01`)))
        months.push(month);
    if (months.length === 0 || !spans[0]) return null;
    const record = await salaryOnRecord(s, {
      personId: person.personId,
      legalEntityId: spans[0].legalEntityId,
      months,
    });
    const rows = months.map((month, i) => {
      const onRecord = record.get(month)?.taxable ?? 4_000_000n;
      // One month is short, as after loss of pay, so the approver has something to look at.
      const taxable = i === 1 ? (onRecord * 90n) / 100n : onRecord;
      return templateRow({
        employeeCode: row.employeeCode!,
        month,
        taxable,
        taxDeducted: 0n,
        professionalTax: 20_000n,
        hra: taxable / 5n,
        basic: (taxable * 2n) / 5n,
      });
    });
    const uploaded = await uploadFigures(s, {
      fileName: `earlier-months-${row.employeeCode}.xlsx`,
      bytes: await openingWorkbook(s, rows),
    });
    if (uploaded.status !== 'dry_run_clean') {
      tally.skip(`${name}'s earlier months: ${uploaded.errors[0]?.message ?? 'not accepted'}`);
      return null;
    }
    return submitBatch(s, uploaded.batchId);
  });
  if (!made) return;
  if (approve) {
    await ctx.approve(made.approvalRequestId, CHECKER, new Date());
    tally.add('sets of earlier months approved');
  } else tally.add('sets of earlier months waiting');
}

const nextMonth = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

export const openingFiguresChapter: Chapter = {
  key: 'openingFigures',
  dependsOn: ['opening', 'pay'],
  order: ['sets of earlier months approved', 'sets of earlier months waiting'],
  async run(ctx, tally) {
    const leaver = CAST.find((m) => m.key === LEAVER_KEY)!.name;
    await part(tally, `${leaver}'s earlier months`, () => bring(ctx, tally, leaver, true));
    await part(tally, `${WAITING}'s earlier months`, () => bring(ctx, tally, WAITING, false));
  },
};
