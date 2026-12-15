import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { and, eq, isNull, ne } from '@solarhr/db/orm';
import {
  employments,
  payrollAdjustments,
  payrollHolds,
  payrollPayGroups,
  payrollRuns,
  positionVersions,
  settlements,
} from '@solarhr/db';
import {
  approveRun,
  createRun,
  excludePerson,
  getVariance,
  listAdjustmentTypes,
  lockRun,
  markReviewed,
  queueCompute,
  releasableHolds,
  requestAdjustment,
  requestHold,
  runChecks,
  runComputeSweep,
  selectRelease,
  sendForVerification as sendRunForVerification,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  debitAccounts,
  generateBankFiles,
  listBankFiles,
  listLayouts,
  listPayments,
  recordPaymentStatus,
  releaseBankFile,
  runOutputsSweep,
  type OutputDeps,
} from '@solarhr/module-payroll-outputs';
import {
  approveSettlement,
  computeAccrual,
  recomputeSettlement,
  requestStatement,
  sendForVerification as sendSettlementForVerification,
  verifySettlement,
} from '@solarhr/module-settlements';
import { addDays, addMonths, lastDayOf } from '../clock';
import { CAST } from '../cast';
import type { StoryContext, Tally } from '../context';
import { monthIndex, timeline, type Timeline } from '../timeline';
import { completeLateRecords } from './people';
import { HR, HR_CHECKER, part, personByName, type Chapter } from './shared';

/*
 * Pay: a monthly run for each pay group, month by month in order. The two oldest months are computed,
 * checked, approved, locked and paid (bank file generated, released by a second payroll person, every
 * payment marked paid, which records the run paid with the bank reference); the month before today's is
 * approved and locked but not yet paid; today's month is a draft with one adjustment and one hold
 * waiting for HR. Payslips, register and journal are produced by the outputs sweep the worker runs;
 * their PDFs are drawn by the worker when it next wakes. The gratuity provision of each closed month
 * is computed before its run is locked. The leaver's final settlement is taken through verification
 * and approval before the run of the leaving month, which pays it.
 *
 * Who does what: the payroll executive prepares, sends and locks; the payroll manager verifies,
 * releases bank files and records payment; the second HR administrator approves.
 */

export const PREPARER = 'payrollexec';
export const CHECKER = 'payroll';
/** Approves runs, adjustments and holds: the HR administrator (never the preparer or the verifier). */
export const APPROVER = HR;

interface Variety {
  month: number | 'current';
  who: string;
  kind: 'hold' | 'award';
  amount?: string;
  reason: string;
  decided: boolean;
}

const VARIETY: Variety[] = [
  {
    month: 0,
    who: 'Ramesh Demo-Meena',
    kind: 'hold',
    reason: 'Bank details are being checked again after a returned payment.',
    decided: true,
  },
  {
    month: 1,
    who: 'Imran Demo-Qureshi',
    kind: 'award',
    amount: '500000',
    reason: 'Spot award for commissioning the Rajasthan block on time.',
    decided: true,
  },
  {
    month: 'current',
    who: 'Kavya Demo-Patel',
    kind: 'award',
    amount: '300000',
    reason: 'Spot award for the clean inspection at the Patan site.',
    decided: false,
  },
  {
    month: 'current',
    who: 'Riya Demo-Agarwal',
    kind: 'hold',
    reason: 'Joining documents are still awaited from the employee.',
    decided: false,
  },
];

async function payGroups(ctx: StoryContext, line: Timeline) {
  const rows = await ctx.db
    .select({
      id: payrollPayGroups.id,
      code: payrollPayGroups.code,
      legalEntityId: payrollPayGroups.legalEntityId,
    })
    .from(payrollPayGroups)
    .where(and(eq(payrollPayGroups.orgId, ctx.orgId), eq(payrollPayGroups.active, true)));
  const ours = line.entities.map((e) => e.id);
  return rows
    .filter((r) => ours.includes(r.legalEntityId))
    .sort((a, b) => (a.code < b.code ? -1 : 1));
}

async function regularRun(
  ctx: StoryContext,
  payGroupId: string,
  month: string,
  kind: 'regular' | 'supplementary' = 'regular',
) {
  const [row] = await ctx.db
    .select()
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.payGroupId, payGroupId),
        eq(payrollRuns.kind, kind),
        eq(payrollRuns.periodFrom, `${month}-01`),
        ne(payrollRuns.status, 'cancelled'),
      ),
    );
  return row;
}

/** Holds and awards of a month, requested on a draft run and decided by HR when the story says so. */
async function variety(
  ctx: StoryContext,
  tally: Tally,
  run: { id: string; legalEntityId: string },
  plans: Variety[],
  at: Date,
) {
  for (const plan of plans) {
    const person = await personByName(ctx, plan.who);
    if (!person) continue;
    // Only on the run of the person's own legal entity (each pay group pays one entity).
    const [seat] = await ctx.db
      .select({ legalEntityId: positionVersions.legalEntityId })
      .from(employments)
      .innerJoin(positionVersions, eq(positionVersions.positionId, employments.positionId))
      .where(and(eq(employments.id, person.employmentId), isNull(positionVersions.effectiveTo)));
    if (seat?.legalEntityId !== run.legalEntityId) continue;
    const table = plan.kind === 'hold' ? payrollHolds : payrollAdjustments;
    const [existing] = await ctx.db
      .select({ id: table.id, status: table.status })
      .from(table)
      .where(and(eq(table.runId, run.id), eq(table.personId, person.personId)));
    let id = existing?.id;
    if (!id) {
      await part(tally, `${plan.kind} for ${plan.who}`, async () => {
        if (plan.kind === 'hold') {
          const hold = await ctx.as(PREPARER, (s) =>
            requestHold(s, { runId: run.id, personId: person.personId, reason: plan.reason }),
          );
          id = hold.id;
        } else {
          const types = await ctx.as(PREPARER, (s) => listAdjustmentTypes(s));
          const type = types.find((t) => t.key === 'spot_award');
          if (!type) throw new Error('no spot award type in the catalogue');
          const adjustment = await ctx.as(PREPARER, (s) =>
            requestAdjustment(s, {
              runId: run.id,
              personId: person.personId,
              typeId: type.id,
              amount: plan.amount!,
              reason: plan.reason,
            }),
          );
          id = adjustment.id;
        }
        tally.add(plan.kind === 'hold' ? 'holds requested' : 'adjustments requested');
      });
    }
    if (!id || !plan.decided) continue;
    const entity = plan.kind === 'hold' ? 'payroll.hold' : 'payroll.adjustment';
    const request = await ctx.requestOf(entity, id);
    if (request?.status === 'pending') await ctx.approve(request.id, APPROVER, at);
  }
}

/** Approves what the story left waiting on a run that is now behind today (a reviewer may have decided it). */
async function decideWaiting(ctx: StoryContext, runId: string, at: Date) {
  for (const [table, entity] of [
    [payrollHolds, 'payroll.hold'],
    [payrollAdjustments, 'payroll.adjustment'],
  ] as const) {
    const rows = await ctx.db
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.runId, runId), eq(table.status, 'pending')));
    for (const row of rows) {
      const request = await ctx.requestOf(entity, row.id);
      if (request?.status === 'pending') await ctx.approve(request.id, APPROVER, at);
    }
  }
}

/** People who cannot be paid yet (no pay, missing code, PAN or bank): left out of the run, with the reason. */
async function excludeIncomplete(ctx: StoryContext, tally: Tally, runId: string) {
  const checks = await ctx.as(PREPARER, (s) => runChecks(s, { runId }));
  const castNames = new Set(CAST.map((m) => m.name));
  const reasons = new Map<string, string>();
  for (const check of checks.checks) {
    if (check.key !== 'incomplete_people' && check.key !== 'no_pay') continue;
    for (const item of check.items) {
      if (!item.personId || reasons.has(item.personId)) continue;
      if (castNames.has(item.personName))
        throw new Error(`${item.personName} cannot be paid (${check.key}: ${item.detail})`);
      reasons.set(
        item.personId,
        check.key === 'no_pay'
          ? 'No approved pay on record yet; paid once HR records it.'
          : 'Employee record incomplete (code, PAN or bank account); paid once completed.',
      );
    }
  }
  for (const [personId, reason] of reasons) {
    await ctx.as(PREPARER, (s) => excludePerson(s, { runId, personId, reason }));
    tally.add('people left out');
  }
}

async function settleLeaver(ctx: StoryContext, tally: Tally, month: string, at: Date) {
  const rows = await ctx.db
    .select({ id: settlements.id, status: settlements.status, last: settlements.lastWorkingDay })
    .from(settlements)
    .where(and(eq(settlements.orgId, ctx.orgId), ne(settlements.status, 'cancelled')));
  for (const row of rows.filter((r) => r.last.startsWith(month))) {
    ctx.clock.pin(at);
    if (row.status === 'draft') {
      await ctx.as(PREPARER, (s) => recomputeSettlement(s, { id: row.id }, { now: at }));
      await ctx.as(PREPARER, (s) => sendSettlementForVerification(s, { id: row.id }));
    }
    const status = async () =>
      (
        await ctx.db
          .select({ status: settlements.status })
          .from(settlements)
          .where(eq(settlements.id, row.id))
      )[0]?.status;
    if ((await status()) === 'verifying')
      await ctx.as(CHECKER, (s) => verifySettlement(s, { id: row.id }));
    if ((await status()) === 'verified') {
      // The HR administrator approves; the second HR person only if the first may not (opened it).
      await ctx
        .as(HR, (s) => approveSettlement(s, { id: row.id }))
        .catch(() => ctx.as(HR_CHECKER, (s) => approveSettlement(s, { id: row.id })));
      tally.add('settlements approved');
    }
  }
}

/** Takes a run as far as the story wants it: to paid, to locked, or a draft with what waits. */
async function advance(
  ctx: StoryContext,
  tally: Tally,
  group: { id: string; legalEntityId: string; code: string },
  month: string,
  target: 'paid' | 'locked' | 'draft',
  line: Timeline,
  kind: 'regular' | 'supplementary' = 'regular',
) {
  const index = monthIndex(line, month);
  // A supplementary run of a month is paid with the next month's salaries.
  const payDate = lastDayOf(kind === 'regular' ? month : addMonths(month, 1));
  const find = () => regularRun(ctx, group.id, month, kind);
  const prepareAt = ctx.clock.at(
    target === 'draft'
      ? ctx.today
      : kind === 'regular'
        ? addDays(line.period(month).to, 3)
        : addDays(payDate, -4),
    '10:00',
  );
  const at = target === 'draft' ? ctx.clock.now : prepareAt;
  ctx.clock.pin(at);
  let run = await find();
  if (!run) {
    await ctx.as(PREPARER, (s) =>
      createRun(
        s,
        kind === 'regular'
          ? { payGroupId: group.id, kind, month }
          : { payGroupId: group.id, kind, month, label: 'Released held salary', payDate },
        { now: at },
      ),
    );
    run = await find();
    tally.add('runs made');
  } else if (run.status === target || (target === 'locked' && run.status === 'paid')) {
    tally.add('runs kept');
    return;
  }
  if (!run) return;
  const plans = VARIETY.filter((v) =>
    target === 'draft' ? v.month === 'current' && index === 3 : v.month === index,
  );
  if (run.status === 'draft') {
    if (kind === 'regular')
      await variety(ctx, tally, { id: run.id, legalEntityId: group.legalEntityId }, plans, at);
    if (target === 'draft') return;
    await decideWaiting(ctx, run.id, at);
    if (kind === 'supplementary') {
      // The held salary of the month is released here (paid once, as computed then). Released in a
      // supplementary run rather than the next regular one: a release added to the person's own
      // row of a regular run gets no payslip (payroll outputs makes release slips only for release
      // rows), so the slips would not add up to the run.
      const releasable = await ctx.as(PREPARER, (s) =>
        releasableHolds(s, { payGroupId: group.id }),
      );
      for (const hold of releasable.filter((h) => h.periodFrom === `${month}-01`)) {
        await ctx.as(PREPARER, (s) => selectRelease(s, { runId: run!.id, holdId: hold.id }));
        tally.add('held salaries released');
      }
    }
    if (kind === 'regular') {
      await settleLeaver(ctx, tally, month, at);
      await completeLateRecords(ctx, tally);
      await excludeIncomplete(ctx, tally, run.id);
    }
    await ctx.as(PREPARER, (s) => queueCompute(s, { runId: run!.id }, { now: at }));
    const swept = await runComputeSweep(ctx.db, { now: at });
    if (swept.failed > 0) throw new Error(`the ${group.code} run of ${month} did not compute`);
    await ctx.as(PREPARER, (s) => sendRunForVerification(s, { runId: run!.id }));
    run = (await find())!;
  }
  if (run.status === 'verifying') {
    const variance = await ctx.as(CHECKER, (s) => getVariance(s, { runId: run!.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await ctx.as(CHECKER, (s) => markReviewed(s, { runId: run!.id, personIds: flagged }));
    await ctx.as(CHECKER, (s) => verifyRun(s, { runId: run!.id }));
    run = (await find())!;
  }
  if (run.status === 'approving') {
    await ctx.as(APPROVER, (s) => approveRun(s, { runId: run!.id }));
    run = (await find())!;
  }
  if (run.status === 'approved') {
    if (kind === 'regular')
      await part(tally, `gratuity provision for ${group.code} ${month}`, async () => {
        await ctx.as(PREPARER, (s) =>
          computeAccrual(s, { legalEntityId: group.legalEntityId, month: `${month}-01` }),
        );
        tally.add('gratuity provisions');
      });
    await ctx.as(PREPARER, (s) => lockRun(s, { runId: run!.id }));
    tally.add('runs locked');
    run = (await find())!;
    // Payslips, register and journal: what the worker's outputs job does (the PDFs wait for the worker).
    await runOutputsSweep(ctx.db, { deps: outputDeps(), now: at });
    await part(tally, `settlement statement for ${month}`, async () => {
      const rows = await ctx.db
        .select({
          id: settlements.id,
          last: settlements.lastWorkingDay,
          state: settlements.statementState,
        })
        .from(settlements)
        .where(
          and(eq(settlements.orgId, ctx.orgId), eq(settlements.legalEntityId, group.legalEntityId)),
        );
      for (const row of rows.filter((r) => r.last.startsWith(month) && r.state === 'none'))
        await ctx.as(PREPARER, (s) => requestStatement(s, { id: row.id }));
    });
  }
  if (target === 'locked' && run.status === 'locked') {
    // The newest locked month: its bank file is made and waits for a second payroll person to release it.
    await part(tally, `the bank file of ${group.code} ${month}`, async () => {
      const layout = (await ctx.as(PREPARER, (s) => listLayouts(s))).find(
        (l) => l.key === 'demo_delimited',
      );
      const [account] = await ctx.as(PREPARER, (s) =>
        debitAccounts(s, { runId: run!.id, onDate: payDate }),
      );
      if (!layout || !account) return;
      const files = await ctx.as(PREPARER, (s) => listBankFiles(s, { runId: run!.id }));
      if (files.length > 0) return;
      // One file made by each payroll person, so each has one waiting for the other to release.
      const maker = group.code.startsWith('DHP') ? CHECKER : PREPARER;
      const result = await ctx.as(maker, (s) =>
        generateBankFiles(s, {
          runId: run!.id,
          layoutId: layout.id,
          debitAccountId: account.id,
          valueDate: payDate,
        }),
      );
      if (result.ok) tally.add('bank files waiting');
    });
  }
  if (target === 'paid' && run.status === 'locked') {
    const paidAt = ctx.clock.at(payDate, '11:00');
    ctx.clock.pin(paidAt);
    const layout = (await ctx.as(PREPARER, (s) => listLayouts(s))).find(
      (l) => l.key === 'demo_delimited',
    );
    const [account] = await ctx.as(PREPARER, (s) =>
      debitAccounts(s, { runId: run!.id, onDate: payDate }),
    );
    if (!layout || !account) throw new Error(`no bank layout or debit account for ${group.code}`);
    const result = await ctx.as(PREPARER, (s) =>
      generateBankFiles(s, {
        runId: run!.id,
        layoutId: layout.id,
        debitAccountId: account.id,
        valueDate: payDate,
      }),
    );
    if (!result.ok && result.reason !== 'nothing_to_pay')
      throw new Error(`bank file for ${group.code} ${month}: ${result.reason}`);
    // Every file still waiting (this one, or one made when the month was the newest) is released.
    const waiting = await ctx.as(PREPARER, (s) => listBankFiles(s, { runId: run!.id }));
    for (const file of waiting.filter((f) => f.status === 'generated')) {
      // Released by the payroll person who did not make it.
      try {
        await ctx.as(CHECKER, (s) => releaseBankFile(s, { fileId: file.id }));
      } catch {
        await ctx.as(PREPARER, (s) => releaseBankFile(s, { fileId: file.id }));
      }
    }
    const payments = await ctx.as(CHECKER, (s) => listPayments(s, { runId: run!.id }));
    for (const payment of payments.filter((p) => p.status !== 'paid'))
      await ctx.as(CHECKER, (s) =>
        recordPaymentStatus(
          s,
          { paymentId: payment.id, status: 'paid', date: payDate },
          { now: paidAt },
        ),
      );
    tally.add('runs paid');
    // What the worker does once a run is paid: the payslips of salaries released in it are made.
    await runOutputsSweep(ctx.db, { deps: outputDeps(), now: paidAt });
  }
}

/*
 * Payslip PDFs are drawn by the worker (it has a browser); with DEMO_STORY_RENDER=true (local runs,
 * the tests, the browser demo database) the story draws them itself, as it does offer letters.
 */
let renderer: ReturnType<typeof createChromiumPdfRenderer> | null = null;
function outputDeps(): OutputDeps {
  if (process.env['DEMO_STORY_RENDER'] !== 'true') return {};
  renderer ??= createChromiumPdfRenderer();
  return { renderer };
}

export const payChapter: Chapter = {
  key: 'pay',
  dependsOn: ['people', 'time'],
  order: ['runs paid', 'runs locked', 'runs made', 'runs kept'],
  async run(ctx, tally) {
    try {
      await payMonths(ctx, tally);
    } finally {
      await renderer?.close();
      renderer = null;
    }
  },
};

async function payMonths(ctx: StoryContext, tally: Tally) {
  {
    const line = await timeline(ctx);
    const groups = await payGroups(ctx, line);
    if (groups.length === 0) throw new Error('no active pay groups for the demo legal entities');
    const closed = line.closed;
    for (const month of line.months) {
      const target: 'paid' | 'locked' | 'draft' =
        month === line.current ? 'draft' : month === closed.at(-1) ? 'locked' : 'paid';
      for (const group of groups) {
        await advance(ctx, tally, group, month, target, line);
        // A salary held in the month before is released by a supplementary run paid with this one.
        const previous = addMonths(month, -1);
        if (target !== 'paid' || !line.months.includes(previous)) continue;
        const existing = await regularRun(ctx, group.id, previous, 'supplementary');
        const held = existing
          ? []
          : (await ctx.as(PREPARER, (s) => releasableHolds(s, { payGroupId: group.id }))).filter(
              (h) => h.periodFrom === `${previous}-01`,
            );
        if (existing || held.length > 0)
          await advance(ctx, tally, group, previous, 'paid', line, 'supplementary');
      }
    }
  }
}
