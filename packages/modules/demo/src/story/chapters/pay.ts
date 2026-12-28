import { and, between, eq, inArray, isNull, ne, or } from '@solarhr/db/orm';
import {
  employments,
  payrollAdjustments,
  payrollHolds,
  payrollPayGroups,
  payrollRunPeople,
  payrollRuns,
  people,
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
  importPaymentResponse,
  listBankFiles,
  listLayouts,
  listPayments,
  releaseBankFile,
  runOutputsSweep,
} from '@solarhr/module-payroll-outputs';
import {
  approveSettlement,
  computeAccrual,
  recomputeSettlement,
  requestStatement,
  sendForVerification as sendSettlementForVerification,
  verifySettlement,
} from '@solarhr/module-settlements';
import { periodsFor } from '@solarhr/module-period-close';
import { addDays, addMonths, lastDayOf } from '../clock';
import { CAST, LEAVER_KEYS } from '../cast';
import type { StoryContext, Tally } from '../context';
import { monthIndex, timeline, type Timeline } from '../timeline';
import { answerAbsence } from './absence';
import { completeLateRecords } from './people';
import { HR, HR_CHECKER, part, personByName, type Chapter } from './shared';

/*
 * Pay: a monthly run for each pay group, month by month in order. The two oldest months are computed,
 * checked, approved, locked and paid (bank file generated, released by a second payroll person, every
 * payment marked paid, which records the run paid with the bank reference); the month before today's is
 * approved and locked but not yet paid; today's month is a draft with one adjustment and one hold
 * waiting for HR. Payslips, register and journal are produced by the outputs sweep the worker runs;
 * their PDFs are drawn by the worker when it next wakes. The gratuity provision of each closed month
 * is computed before its run is locked. The final settlement of each of the story's leavers (the one
 * who has left, and later the two serving notice) is taken through verification and approval before
 * the run of their leaving month, which pays it.
 *
 * Who does what: the payroll executive prepares, sends and locks; the payroll manager verifies,
 * releases bank files and records payment; the second HR administrator approves.
 */

/** Rule-engine codes of a month the rule packs do not cover (the pack's own end, never a typed date). */
const RULE_GAPS = ['NO_RULE', 'NO_REGIME', 'NO_SLAB', 'PIN_VERSION_MISSING'];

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
async function decideWaiting(ctx: StoryContext, runId: string, at: Date): Promise<number> {
  // Only the story's own holds and awards (its reasons); anything else pending is a visitor's.
  const reasons = new Set(VARIETY.map((v) => v.reason));
  let others = 0;
  for (const [table, entity] of [
    [payrollHolds, 'payroll.hold'],
    [payrollAdjustments, 'payroll.adjustment'],
  ] as const) {
    const rows = await ctx.db
      .select({ id: table.id, reason: table.reason })
      .from(table)
      .where(and(eq(table.runId, runId), eq(table.status, 'pending')));
    for (const row of rows) {
      if (!reasons.has(row.reason)) {
        others += 1;
        continue;
      }
      const request = await ctx.requestOf(entity, row.id);
      if (request?.status === 'pending') await ctx.approve(request.id, APPROVER, at);
    }
  }
  return others;
}

/**
 * What would stop the run that the story did not make: people who cannot be paid yet (no pay, a
 * missing code, PAN or bank account). Such a run waits; the story leaves nobody out of one, except
 * the person who stopped coming, whom the absence findings name (`answerAbsence`).
 */
async function runFindings(ctx: StoryContext, runId: string) {
  const checks = await ctx.as(PREPARER, (s) => runChecks(s, { runId }));
  const names = new Set<string>();
  const absent: { key: string; personId: string | null; personName: string }[] = [];
  for (const check of checks.checks)
    if (check.key === 'incomplete_people' || check.key === 'no_pay')
      for (const item of check.items) names.add(item.personName);
    else if (check.key.startsWith('absence_') && check.severity === 'blocking')
      for (const item of check.items)
        absent.push({ key: check.key, personId: item.personId, personName: item.personName });
  return { unpaid: [...names], absent };
}

/** The settlements of the story's own leavers (a visitor's settlement is theirs to take forward). */
async function leaverSettlements(ctx: StoryContext, legalEntityId: string, month: string) {
  const names = CAST.filter((m) => LEAVER_KEYS.includes(m.key)).map((m) => m.name);
  return ctx.db
    .select({
      id: settlements.id,
      name: people.fullName,
      status: settlements.status,
      state: settlements.statementState,
    })
    .from(settlements)
    .innerJoin(people, eq(people.id, settlements.personId))
    .where(
      and(
        eq(settlements.orgId, ctx.orgId),
        eq(settlements.legalEntityId, legalEntityId),
        inArray(people.fullName, names),
        between(settlements.lastWorkingDay, `${month}-01`, lastDayOf(month)),
        ne(settlements.status, 'cancelled'),
      ),
    )
    .orderBy(settlements.lastWorkingDay, settlements.id);
}

/**
 * Takes the settlements of the story's leavers of a month through verification and approval, before
 * the run that pays them. One the services refuse (a visitor opened a clearance again) is said on the
 * chapter's line, and the run waits for it (see `openSettlements`).
 */
async function settleLeavers(
  ctx: StoryContext,
  tally: Tally,
  legalEntityId: string,
  month: string,
  at: Date,
) {
  for (const row of await leaverSettlements(ctx, legalEntityId, month)) {
    const status = async () =>
      (
        await ctx.db
          .select({ status: settlements.status })
          .from(settlements)
          .where(eq(settlements.id, row.id))
      )[0]?.status;
    await part(tally, `${row.name}'s final settlement`, async () => {
      ctx.clock.pin(at);
      if (row.status === 'draft') {
        await ctx.as(PREPARER, (s) => recomputeSettlement(s, { id: row.id }, { now: at }));
        await ctx.as(PREPARER, (s) => sendSettlementForVerification(s, { id: row.id }));
      }
      if ((await status()) === 'verifying')
        await ctx.as(CHECKER, (s) => verifySettlement(s, { id: row.id }));
      if ((await status()) === 'verified') {
        // The HR administrator approves; the second HR person only if the first may not (opened it).
        await ctx
          .as(HR, (s) => approveSettlement(s, { id: row.id }))
          .catch((error: { code?: string }) => {
            if (!String(error.code ?? '').startsWith('errors.settlements.')) throw error;
            return ctx.as(HR_CHECKER, (s) => approveSettlement(s, { id: row.id }));
          });
        tally.add('settlements approved');
      }
    });
  }
}

/**
 * How many people the run pays in full have a final settlement that is not approved, or is on hold:
 * payroll refuses to lock such a run, so it is not even computed. Someone left out of the run stops
 * nothing. What the story's own leavers leave here is a visitor's doing, or someone else's exit
 * that a visitor approved on the site.
 */
async function openSettlements(
  ctx: StoryContext,
  run: { id: string },
  legalEntityId: string,
  month: string,
): Promise<number> {
  const out = await ctx.db
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.state, 'excluded')));
  const excluded = new Set(out.map((r) => r.personId));
  const open = await ctx.db
    .select({ personId: settlements.personId })
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, ctx.orgId),
        eq(settlements.legalEntityId, legalEntityId),
        between(settlements.lastWorkingDay, `${month}-01`, lastDayOf(month)),
        or(
          inArray(settlements.status, ['draft', 'verifying', 'verified']),
          and(eq(settlements.status, 'approved'), eq(settlements.onHold, true)),
        ),
      ),
    );
  return open.filter((r) => !excluded.has(r.personId)).length;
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
): Promise<'done' | 'waits'> {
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
    return 'done';
  }
  if (!run) return 'done';
  const plans = VARIETY.filter((v) =>
    target === 'draft' ? v.month === 'current' && index === 3 : v.month === index,
  );
  if (run.status === 'draft') {
    const draft = { id: run.id, legalEntityId: group.legalEntityId };
    if (kind === 'regular')
      await tally.timed('holds and awards', () => variety(ctx, tally, draft, plans, at));
    if (target === 'draft') return 'done';
    const others = await decideWaiting(ctx, run.id, at);
    if (others > 0) {
      tally.note(
        `the ${group.code} run of ${month} waits: ${others} holds or awards HR opened on the site`,
      );
      return 'waits';
    }
    if (kind === 'supplementary') {
      // The held salary of the month is released here (paid once, as computed then), in a
      // supplementary run so the demo shows one. The person has only the release row in it, so one
      // release slip is made when it is paid (payroll outputs' release slips) and no other.
      const releasable = await ctx.as(PREPARER, (s) =>
        releasableHolds(s, { payGroupId: group.id }),
      );
      for (const hold of releasable.filter((h) => h.periodFrom === `${month}-01`)) {
        await ctx.as(PREPARER, (s) => selectRelease(s, { runId: run!.id, holdId: hold.id }));
        tally.add('held salaries released');
      }
    }
    if (kind === 'regular') {
      await completeLateRecords(ctx, tally);
      const { unpaid, absent } = await tally.timed('people checked', () =>
        runFindings(ctx, draft.id),
      );
      if (unpaid.length > 0) {
        tally.note(
          `the ${group.code} run of ${month} waits: ${unpaid.length} people cannot be paid yet (${unpaid.slice(0, 3).join(', ')}${unpaid.length > 3 ? ', …' : ''})`,
        );
        return 'waits';
      }
      const waiting = await answerAbsence(ctx, month, absent, at, (personId) =>
        ctx.as(PREPARER, (s) =>
          excludePerson(s, {
            runId: draft.id,
            personId,
            reason: 'Absent without notice: paid later if they return.',
          }),
        ),
      );
      if (waiting) {
        tally.note(
          `the ${group.code} run of ${month} waits for HR: an absence case needs a decision`,
        );
        return 'waits';
      }
    }
    // A period still open (it waits for HR) cannot be computed: the run waits with it.
    const [period] = await ctx.as(PREPARER, (s) =>
      periodsFor(s, {
        legalEntityId: group.legalEntityId,
        from: line.period(month).from,
        to: line.period(month).from,
      }),
    );
    if (period && period.status !== 'closed') {
      tally.note(`the ${group.code} run of ${month} waits for its attendance period to close`);
      return 'waits';
    }
    // After the period check: a settlement approved while the attendance is still open would no longer
    // match what the run computes once it closes.
    if (kind === 'regular') {
      await tally.timed('settlements', () =>
        settleLeavers(ctx, tally, group.legalEntityId, month, at),
      );
      const open = await openSettlements(ctx, run, group.legalEntityId, month);
      if (open > 0) {
        tally.note(
          `the ${group.code} run of ${month} waits for HR: ${open} final settlements are not approved yet, or are on hold`,
        );
        return 'waits';
      }
    }
    const swept = await tally.timed('compute', async () => {
      await ctx.as(PREPARER, (s) => queueCompute(s, { runId: draft.id }, { now: at }));
      return runComputeSweep(ctx.db, { now: at });
    });
    const computed = (await find())!;
    const blockedByRules = async () =>
      (await ctx.as(PREPARER, (s) => runChecks(s, { runId: computed.id }))).checks.some(
        (c) =>
          c.key === 'engine_blocked' &&
          c.items.some((i) => RULE_GAPS.some((code) => (i.detail ?? '').includes(code))),
      );
    // Sending checks the run itself, and refuses one with anything blocking: only then is it asked
    // whether the rule packs are the reason.
    const refused = async () => {
      try {
        await tally.timed('send', () =>
          ctx.as(PREPARER, (s) => sendRunForVerification(s, { runId: computed.id })),
        );
        return false;
      } catch (error) {
        const blocking =
          (error as { code?: string }).code === 'errors.payrollRun.blockingChecks' &&
          (await blockedByRules());
        if (!blocking) throw error;
        return true;
      }
    };
    if (swept.failed > 0 || computed.computeState === 'failed' || (await refused())) {
      if (
        computed.computeState === 'failed' &&
        !(await blockedByRules()) &&
        !computed.computeError?.includes('computeFailed')
      )
        throw new Error(
          `the ${group.code} run of ${month} did not compute (${computed.computeError})`,
        );
      // The rule packs end (the demo packs cover tax years to 31 March 2027): the run stays a draft,
      // computed as far as it goes, and the first deploy after new packs computes it again.
      tally.note(`the ${group.code} run of ${month} waits for rule packs that cover it`);
      return 'waits';
    }
    run = (await find())!;
  }
  if (run.status === 'verifying') {
    await tally.timed('verify', async () => {
      const variance = await ctx.as(CHECKER, (s) => getVariance(s, { runId: run!.id }));
      const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
      if (flagged.length > 0)
        await ctx.as(CHECKER, (s) => markReviewed(s, { runId: run!.id, personIds: flagged }));
      await ctx.as(CHECKER, (s) => verifyRun(s, { runId: run!.id }));
    });
    run = (await find())!;
  }
  if (run.status === 'approving') {
    await tally.timed('approve', () => ctx.as(APPROVER, (s) => approveRun(s, { runId: run!.id })));
    run = (await find())!;
  }
  if (run.status === 'approved') {
    if (kind === 'regular')
      await part(tally, `gratuity provision for ${group.code} ${month}`, async () => {
        await tally.timed('gratuity provision', () =>
          ctx.as(PREPARER, (s) =>
            computeAccrual(s, { legalEntityId: group.legalEntityId, month: `${month}-01` }),
          ),
        );
        tally.add('gratuity provisions');
      });
    await tally.timed('lock', () => ctx.as(PREPARER, (s) => lockRun(s, { runId: run!.id })));
    tally.add('runs locked');
    run = (await find())!;
    // Payslips, register and journal: what the worker's outputs job does (the PDFs wait for the worker).
    await tally.timed('outputs', () => runOutputsSweep(ctx.db, { now: at }));
    await part(tally, `settlement statement for ${month}`, async () => {
      const rows = await leaverSettlements(ctx, group.legalEntityId, month);
      for (const row of rows.filter((r) => r.state === 'none'))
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
      const result = await tally.timed('bank files', () =>
        ctx.as(maker, (s) =>
          generateBankFiles(s, {
            runId: run!.id,
            layoutId: layout.id,
            debitAccountId: account.id,
            valueDate: payDate,
          }),
        ),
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
    const result = await tally.timed('bank files', () =>
      ctx.as(PREPARER, (s) =>
        generateBankFiles(s, {
          runId: run!.id,
          layoutId: layout.id,
          debitAccountId: account.id,
          valueDate: payDate,
        }),
      ),
    );
    if (!result.ok && result.reason !== 'nothing_to_pay')
      throw new Error(`bank file for ${group.code} ${month}: ${result.reason}`);
    // Every file still waiting (this one, or one made when the month was the newest) is released.
    const waiting = await ctx.as(PREPARER, (s) => listBankFiles(s, { runId: run!.id }));
    for (const file of waiting.filter((f) => f.status === 'generated')) {
      // Released by the payroll person who did not make it.
      try {
        await tally.timed('bank files', () =>
          ctx.as(CHECKER, (s) => releaseBankFile(s, { fileId: file.id })),
        );
      } catch (error) {
        // Only the engine's "you made it" refusal moves the release to the other payroll person.
        const code = String((error as { code?: string }).code ?? '');
        if (!code.startsWith('errors.approvals.') && code !== 'errors.core.makerChecker')
          throw error;
        await ctx.as(PREPARER, (s) => releaseBankFile(s, { fileId: file.id }));
      }
    }
    const payments = await ctx.as(CHECKER, (s) => listPayments(s, { runId: run!.id }));
    // The bank's response file, read in once for the whole run. (Marking payments one by one lists
    // and opens every payment of the run again after each.)
    const unpaid = payments.filter((p) => p.status !== 'paid');
    if (unpaid.length > 0) {
      const day = payDate.split('-').reverse().join('/');
      const text = [
        'Reference,Status,Reason,Date,Bank reference',
        ...unpaid.map((p) => `${p.reference},SUCCESS,,${day},`),
      ].join('\n');
      await tally.timed('payments', () =>
        ctx.as(CHECKER, (s) =>
          importPaymentResponse(
            s,
            { runId: run!.id, layoutId: layout.id, text, commit: true },
            { now: paidAt },
          ),
        ),
      );
    }
    tally.add('runs paid');
    // What the worker does once a run is paid: the payslips of salaries released in it are made.
    await tally.timed('outputs', () => runOutputsSweep(ctx.db, { now: paidAt }));
  }
  return 'done';
}

/*
 * Payslip and register PDFs are drawn by the worker, never by the story: it has a browser and the
 * release has none. The demo browser database has no worker, so `e2e-prepare` draws them after the
 * release (`src/draw-outputs.ts`).
 */

export const payChapter: Chapter = {
  key: 'pay',
  // 13,810 once final settlements are gathered again at verify and approve (stale figures refused).
  statementBudget: 15_200,
  dependsOn: ['people', 'time'],
  order: ['runs paid', 'runs locked', 'runs made', 'runs kept'],
  run: payMonths,
};

async function payMonths(ctx: StoryContext, tally: Tally) {
  {
    const line = await timeline(ctx);
    const groups = await payGroups(ctx, line);
    if (groups.length === 0) throw new Error('no active pay groups for the demo legal entities');
    const closed = line.closed;
    // A group whose run waits (for HR, for a closed period, for rule packs) goes no further this time.
    const waiting = new Set<string>();
    for (const month of line.months) {
      const target: 'paid' | 'locked' | 'draft' =
        month === line.current ? 'draft' : month === closed.at(-1) ? 'locked' : 'paid';
      for (const group of groups) {
        if (waiting.has(group.id)) continue;
        if ((await advance(ctx, tally, group, month, target, line)) === 'waits') {
          waiting.add(group.id);
          continue;
        }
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
          if (
            (await advance(ctx, tally, group, previous, 'paid', line, 'supplementary')) === 'waits'
          )
            waiting.add(group.id);
      }
    }
  }
}
