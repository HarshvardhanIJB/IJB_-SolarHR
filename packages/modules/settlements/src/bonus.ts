import { and, asc, desc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  bonusRunPeople,
  bonusRuns,
  legalEntities,
  payrollRuns,
  settlements,
  type BonusRunRow,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  approveRequest,
  defineApprovalEntity,
  rejectRequest,
  resubmitRequest,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { employmentFactsList } from '@solarhr/module-compensation';
import { runsResource, wageHistory } from '@solarhr/module-payroll-run';
import { assertRulesVerified } from '@solarhr/module-rules';
import { computeBonus, type BonusOutcome } from '@solarhr/payroll';
import { isBusinessDate, parseDecimal, type RuleBook } from '@solarhr/rules';
import { now as clockNow } from './clock';
import { AUDIT, BONUS_ENTITY, COUNTRY, SEAL, type BonusRunStatus } from './constants';
import {
  can,
  delegated,
  keyedHash,
  orgToday,
  personNames,
  require_,
  sealJson,
  trustedSession,
  unsealJson,
  userNames,
} from './context';
import { settlementPermissions as p } from './permissions';
import { readSettlementPolicy, rulesBook } from './policy';
import { bonusUnpaid, type BonusUnpaidRow } from './unpaid';
import {
  accountingYearOf,
  aggregateShown,
  fingerprintMonths,
  monthEnd,
  payMonthLate,
} from './pure';
import { minimumWageOf } from './facts';
import { bonusRunsResource } from './resources';

/*
 * The statutory bonus and ex-gratia run (PAY-14, STAT-05): one legal entity, one accounting year.
 * Everyone paid by a locked run of the entity in the year is listed with the outcome: eligible
 * (statutory bonus, from the `bonus` pack on the bonus wages of the months worked, at the rate the
 * company chose inside the pack's limits), ex-gratia only (above the eligibility wage; company
 * policy, its own line) or excluded with the reason (days worked short, no wages, settled in a
 * final settlement). Draft → approving → approved → paid; the preparer never approves. It is paid
 * with the regular payroll run of the pay month chosen (payroll.ts) and the register lists it.
 */

export type { BonusRunRow };

export interface BonusPersonOutcome extends BonusOutcome {
  exGratiaCategory: string;
  /**
   * A leaver whose final settlement paid this year's bonus pro rata (review 4): what it paid and at
   * which rate. The row is not payable here; the outcome beside it is the declared rate's, so the
   * register shows any shortfall.
   */
  paidAtExit?: { bonus: bigint; exGratia: bigint; ratePercent: string };
}

interface BonusTotals {
  bonus: bigint;
  exGratia: bigint;
  people: number;
  eligible: number;
  exGratiaPeople: number;
  /** People with a month whose minimum wage should apply but no order resolves. */
  minimumWageUnknown?: number;
  versionIds: string[];
}

const bonusYear = (book: RuleBook, date: string) => {
  const policy = readSettlementPolicy(book, date);
  return accountingYearOf(date, policy.bonusYearStartMonth);
};

/** The pack's limits for the year (for the form): minimum and maximum rate, percent. */
export async function bonusLimits(
  s: ScopedSession,
  input: { yearTo: string },
): Promise<{ minimumRate: string; maximumRate: string; defaultRate: string }> {
  require_(s, p['settlements.bonus.read']);
  const book = await rulesBook(s);
  const r = book.resolve('bonus', { date: input.yearTo, scope: { country: COUNTRY } });
  const pct = (name: string) => {
    const f = r.field(name);
    return f.kind === 'rate' ? f.percent : '0';
  };
  return {
    minimumRate: pct('minimum_rate'),
    maximumRate: pct('maximum_rate'),
    defaultRate: readSettlementPolicy(book, input.yearTo).policy.bonusRatePercent,
  };
}

/** Opens a draft bonus run for a legal entity and accounting year. */
export async function createBonusRun(
  s: ScopedSession,
  input: {
    legalEntityId: string;
    /** Any date in the accounting year. */
    yearOf: string;
    ratePercent: string;
    exGratia: boolean;
    /** `YYYY-MM-01`: paid with the regular run of this month. */
    payMonth: string;
  },
  options: { now?: Date } = {},
): Promise<BonusRunRow> {
  require_(s, p['settlements.bonus.prepare']);
  if (!isBusinessDate(input.yearOf) || !/^\d{4}-\d{2}-01$/.test(input.payMonth))
    throw new ValidationError('errors.settlements.badDate');
  const book = await rulesBook(s);
  const year = bonusYear(book, input.yearOf);
  const today = await orgToday(s, options.now);
  if (year.to >= today) throw new ValidationError('errors.settlements.yearNotEnded');
  if (input.payMonth <= year.to) throw new ValidationError('errors.settlements.payMonthEarly');
  await checkRate(s, input.ratePercent, year.to);
  const r = book.resolve('bonus', { date: year.to, scope: { country: COUNTRY } });
  const within = Number(r.count('payment_within_months').n / r.count('payment_within_months').d);
  const [y, m] = year.to.split('-').map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + within;
  const dueMonth = `${(idx - (idx % 12)) / 12}-${String((idx % 12) + 1).padStart(2, '0')}-01`;
  const [clash] = await s.tx
    .select({ id: bonusRuns.id })
    .from(bonusRuns)
    .where(
      and(
        eq(bonusRuns.orgId, s.actor.orgId),
        eq(bonusRuns.legalEntityId, input.legalEntityId),
        eq(bonusRuns.yearFrom, year.from),
        sql`${bonusRuns.status} <> 'cancelled'`,
      ),
    );
  if (clash) throw new ConflictError('errors.settlements.bonusRunExists');
  const run = await s.create(bonusRunsResource, {
    legalEntityId: input.legalEntityId,
    yearFrom: year.from,
    yearTo: year.to,
    ratePercent: input.ratePercent,
    exGratia: input.exGratia,
    payMonth: input.payMonth,
    status: 'draft',
    dueOn: monthEnd(dueMonth),
  });
  await s.audit({
    action: 'settlements.bonus_run.created',
    entityType: AUDIT.bonusRun,
    entityId: run.id,
    after: { yearFrom: year.from, rate: input.ratePercent },
  });
  return computeBonusRun(s, { runId: run.id }, options);
}

async function checkRate(s: ScopedSession, rate: string, yearTo: string) {
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(rate)) throw new ValidationError('errors.settlements.badRate');
  const limits = await bonusLimits(s, { yearTo });
  const v = parseDecimal(rate);
  const min = parseDecimal(limits.minimumRate);
  const max = parseDecimal(limits.maximumRate);
  if (v.n * min.d < min.n * v.d || v.n * max.d > max.n * v.d)
    throw new ValidationError('errors.settlements.rateOutsideLimits');
}

async function loadRun(s: ScopedSession, runId: string, lock = false): Promise<BonusRunRow> {
  await s.get(bonusRunsResource, runId);
  const q = trustedSession(s)
    .tx.select()
    .from(bonusRuns)
    .where(and(eq(bonusRuns.orgId, s.actor.orgId), eq(bonusRuns.id, runId)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new NotFoundError();
  return row;
}

/** Changes the rate or ex-gratia choice of a draft and computes again. */
export async function updateBonusRun(
  s: ScopedSession,
  input: { runId: string; ratePercent: string; exGratia: boolean; payMonth: string },
  options: { now?: Date } = {},
): Promise<BonusRunRow> {
  require_(s, p['settlements.bonus.prepare']);
  const run = await loadRun(s, input.runId, true);
  if (run.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  if (!/^\d{4}-\d{2}-01$/.test(input.payMonth) || input.payMonth <= run.yearTo)
    throw new ValidationError('errors.settlements.payMonthEarly');
  await checkRate(s, input.ratePercent, run.yearTo);
  await trustedSession(s)
    .tx.update(bonusRuns)
    .set({ ratePercent: input.ratePercent, exGratia: input.exGratia, payMonth: input.payMonth })
    .where(eq(bonusRuns.id, run.id));
  return computeBonusRun(s, { runId: run.id }, options);
}

interface Gathered {
  people: {
    personId: string;
    employmentId: string | null;
    departmentId: string | null;
    outcome: BonusPersonOutcome | null;
    settled: boolean;
  }[];
  fingerprint: string;
  totals: BonusTotals;
}

async function gather(s: ScopedSession, run: BonusRunRow, book: RuleBook): Promise<Gathered> {
  const d = delegated(s, ['payroll.result.read', 'compensation.payroll_input.read']);
  const months = await wageHistory(d, {
    legalEntityId: run.legalEntityId,
    from: run.yearFrom,
    to: run.yearTo,
  });
  const byPerson = new Map<string, typeof months>();
  for (const m of months) byPerson.set(m.personId, [...(byPerson.get(m.personId) ?? []), m]);
  const ids = [...byPerson.keys()];
  const facts = ids.length
    ? await employmentFactsList(
        d,
        run.yearTo,
        'compensation.payroll_input.read',
        sql`e.person_id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      )
    : [];
  const seat = new Map<string, (typeof facts)[number]>();
  for (const f of facts) {
    const have = seat.get(f.personId);
    if (!have || have.startDate < f.startDate) seat.set(f.personId, f);
  }
  // Leavers whose final settlement paid the year's bonus.
  const settledRows = ids.length
    ? await trustedSession(s)
        .tx.select({ personId: settlements.personId, resultEnc: settlements.resultEnc })
        .from(settlements)
        .where(
          and(
            eq(settlements.orgId, s.actor.orgId),
            inArray(settlements.personId, ids),
            inArray(settlements.status, ['approved', 'paid']),
            gte(settlements.lastWorkingDay, run.yearFrom),
            lte(settlements.lastWorkingDay, run.yearTo),
          ),
        )
    : [];
  const settled = new Set<string>();
  const atExit = new Map<string, { bonus: bigint; exGratia: bigint; ratePercent: string }>();
  for (const r of settledRows) {
    if (!r.resultEnc) continue;
    const result = await unsealJson<{ bonus: BonusOutcome | null }>(
      s,
      'settlements.result',
      r.resultEnc,
    );
    if (!result.bonus) continue;
    settled.add(r.personId);
    const had = atExit.get(r.personId);
    atExit.set(r.personId, {
      bonus: (had?.bonus ?? 0n) + result.bonus.bonus,
      exGratia: (had?.exGratia ?? 0n) + result.bonus.exGratia,
      ratePercent: result.bonus.rateApplied,
    });
  }
  const policy = readSettlementPolicy(book, run.yearTo);
  const totals: BonusTotals = {
    bonus: 0n,
    exGratia: 0n,
    people: 0,
    eligible: 0,
    exGratiaPeople: 0,
    versionIds: [...policy.versionIds],
  };
  const people: Gathered['people'] = [];
  for (const personId of ids.sort()) {
    const list = byPerson.get(personId)!;
    const f = seat.get(personId);
    const isSettled = settled.has(personId);
    let outcome: BonusPersonOutcome;
    // Everyone is computed at the declared rate; a settled leaver's figure is shown, not paid.
    {
      const warnings: string[] = [];
      const months = list.map((m) => ({
        periodFrom: m.periodFrom,
        bonusWage: m.bonusWage,
        daysWorked: m.payableDays,
        minimumWageMonthly: minimumWageOf(book, m, warnings),
      }));
      if (warnings.length > 0 && !isSettled)
        totals.minimumWageUnknown = (totals.minimumWageUnknown ?? 0) + 1;
      const o = computeBonus(book, {
        scope: { country: COUNTRY },
        date: run.yearTo,
        months,
        ratePercent: run.ratePercent,
        exGratia: run.exGratia ? policy.policy.exGratia : null,
      });
      outcome = { ...o, exGratiaCategory: policy.policy.categories.exGratia };
      // Paid in the final settlement: shown beside the declared rate's amount, never paid here.
      if (isSettled) {
        outcome.paidAtExit = atExit.get(personId)!;
        totals.people += 1;
        people.push({
          personId,
          employmentId: f?.employmentId ?? null,
          departmentId: f?.departmentId ?? null,
          outcome,
          settled: true,
        });
        continue;
      }
      totals.bonus += o.bonus;
      totals.exGratia += o.exGratia;
      if (o.bonus > 0n) totals.eligible += 1;
      if (o.exGratia > 0n) totals.exGratiaPeople += 1;
      totals.versionIds.push(...o.versionIds);
    }
    totals.people += 1;
    people.push({
      personId,
      employmentId: f?.employmentId ?? null,
      departmentId: f?.departmentId ?? null,
      outcome,
      settled: isSettled,
    });
  }
  totals.versionIds = [...new Set(totals.versionIds)].sort();
  const fingerprint = keyedHash(s.actor.orgId, {
    months: fingerprintMonths(months),
    settled: [...settled].sort(),
    rate: run.ratePercent,
    exGratia: run.exGratia,
    policy: policy.versionIds,
  });
  return { people, fingerprint, totals };
}

/** Computes a draft bonus run from the locked runs of its year. */
export async function computeBonusRun(
  s: ScopedSession,
  input: { runId: string },
  options: { now?: Date } = {},
): Promise<BonusRunRow> {
  require_(s, p['settlements.bonus.prepare']);
  const run = await loadRun(s, input.runId, true);
  if (run.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  const book = await rulesBook(s);
  const g = await gather(s, run, book);
  const t = trustedSession(s);
  await t.tx.delete(bonusRunPeople).where(eq(bonusRunPeople.runId, run.id));
  for (const person of g.people) {
    const o = person.outcome;
    await t.tx.insert(bonusRunPeople).values({
      orgId: s.actor.orgId,
      runId: run.id,
      personId: person.personId,
      employmentId: person.employmentId,
      departmentId: person.departmentId,
      // A leaver paid in the final settlement is never payable here (`settledElsewhere`).
      outcome:
        !o || person.settled
          ? 'excluded'
          : o.bonus > 0n
            ? 'eligible'
            : o.exGratia > 0n
              ? 'ex_gratia'
              : 'excluded',
      exclusion:
        !o || person.settled ? 'settled' : o.bonus > 0n ? null : (o.exclusion ?? 'no_wages'),
      resultEnc: o ? await sealJson(s, SEAL.bonusPerson, o) : null,
      settledElsewhere: person.settled,
    });
  }
  const [updated] = await t.tx
    .update(bonusRuns)
    .set({
      computedAt: options.now ?? clockNow(),
      computedBy: s.actor.userId,
      fingerprint: { v: 1, hash: g.fingerprint },
      totalsEnc: await sealJson(s, SEAL.bonusTotals, g.totals),
      personCount: g.totals.people,
      eligibleCount: g.totals.eligible,
      updatedBy: s.actor.userId,
    })
    .where(eq(bonusRuns.id, run.id))
    .returning();
  await s.audit({
    action: 'settlements.bonus_run.computed',
    entityType: AUDIT.bonusRun,
    entityId: run.id,
    after: { people: g.totals.people, eligible: g.totals.eligible },
  });
  return updated!;
}

async function stale(s: ScopedSession, run: BonusRunRow): Promise<boolean> {
  if (run.status !== 'draft' || !run.fingerprint) return false;
  const g = await gather(s, run, await rulesBook(s));
  return (run.fingerprint as { hash?: string }).hash !== g.fingerprint;
}

async function move(
  s: ScopedSession,
  run: BonusRunRow,
  to: BonusRunStatus,
  patch: Partial<typeof bonusRuns.$inferInsert>,
  action: string,
): Promise<BonusRunRow> {
  const [updated] = await trustedSession(s)
    .tx.update(bonusRuns)
    .set({ status: to, ...patch, updatedBy: s.actor.userId })
    .where(eq(bonusRuns.id, run.id))
    .returning();
  await s.audit({
    action: `settlements.bonus_run.${action}`,
    entityType: AUDIT.bonusRun,
    entityId: run.id,
    before: { status: run.status },
    after: { status: to },
  });
  return updated!;
}

const titleOf = async (s: ScopedSession, run: BonusRunRow) => {
  const [e] = await s.tx
    .select({ code: legalEntities.code })
    .from(legalEntities)
    .where(eq(legalEntities.id, run.legalEntityId));
  return `Approve statutory bonus ${run.yearFrom.slice(0, 4)}-${run.yearTo.slice(2, 4)}, ${e?.code ?? 'entity'}`;
};

/** Sends a computed, current draft for approval. The sender is the preparer. */
export async function sendBonusRun(
  s: ScopedSession,
  input: { runId: string },
): Promise<BonusRunRow> {
  require_(s, p['settlements.bonus.prepare']);
  const run = await loadRun(s, input.runId, true);
  if (run.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  if (!run.computedAt) throw new ConflictError('errors.settlements.notComputed');
  if (await stale(s, run)) throw new ConflictError('errors.settlements.stale');
  // A real site: the bonus is worked out from rule versions that must be verified first.
  if (run.totalsEnc) {
    const totals = await unsealJson<BonusTotals>(s, SEAL.bonusTotals, run.totalsEnc);
    await assertRulesVerified(s, totals.versionIds);
  }
  const moved = await move(
    s,
    run,
    'approving',
    { preparedBy: s.actor.userId, preparedAt: clockNow(), sentBackComment: null },
    'sent_for_approval',
  );
  const title = await titleOf(s, run);
  const [sentBack] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, BONUS_ENTITY),
        eq(approvalRequests.entityId, run.id),
        eq(approvalRequests.status, 'sent_back'),
      ),
    );
  if (sentBack) await resubmitRequest(s, sentBack.id, { title, comment: null });
  else
    await submitForApproval(s, {
      entityType: BONUS_ENTITY,
      entityId: run.id,
      makerId: s.actor.userId!,
      title,
      facts: { legalEntityId: run.legalEntityId },
    });
  return moved;
}

async function pending(s: ScopedSession, runId: string) {
  const [r] = await s.tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, BONUS_ENTITY),
        eq(approvalRequests.entityId, runId),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  if (!r) throw new NotFoundError();
  return r;
}

/*
 * Deciding a bonus run takes its locks in the inbox's order: the approval request (the engine), then
 * the run (the handlers below). The run is therefore read here without a lock, only to refuse early;
 * whoever decided first is seen by the engine, which refuses a request that is no longer pending,
 * and by the approval handler, which checks the locked run again.
 */
export async function approveBonusRun(
  s: ScopedSession,
  input: { runId: string; comment?: string | undefined },
): Promise<BonusRunRow> {
  require_(s, p['settlements.bonus.approve']);
  const run = await loadRun(s, input.runId);
  if (run.status !== 'approving') throw new ConflictError('errors.settlements.notApproving');
  if (run.preparedBy === s.actor.userId)
    throw new AccessDeniedError('errors.settlements.ownBonusRun');
  await approveRequest(s, (await pending(s, run.id)).id, { comment: input.comment ?? null });
  return loadRun(s, run.id);
}

export async function sendBackBonusRun(
  s: ScopedSession,
  input: { runId: string; comment: string },
): Promise<BonusRunRow> {
  require_(s, p['settlements.bonus.approve']);
  const comment = input.comment.trim();
  if (comment.length < 3) throw new ValidationError('errors.settlements.commentRequired');
  const run = await loadRun(s, input.runId);
  if (run.status !== 'approving') throw new ConflictError('errors.settlements.notApproving');
  if (run.preparedBy === s.actor.userId)
    throw new AccessDeniedError('errors.settlements.ownBonusRun');
  await rejectRequest(s, (await pending(s, run.id)).id, { comment });
  return loadRun(s, run.id);
}

export async function cancelBonusRun(
  s: ScopedSession,
  input: { runId: string },
): Promise<BonusRunRow> {
  require_(s, p['settlements.bonus.prepare']);
  const run = await loadRun(s, input.runId, true);
  if (run.status !== 'draft') throw new ConflictError('errors.settlements.notDraft');
  return move(s, run, 'cancelled', {}, 'cancelled');
}

let registered = false;
export function registerBonusApproval(): void {
  if (registered) return;
  registered = true;
  const back = async ({
    session,
    trusted,
    request,
    comment,
  }: {
    session: ScopedSession;
    trusted: ScopedSession;
    request: { entityId: string };
    comment: string | null;
  }) => {
    const [run] = await trusted.tx
      .select()
      .from(bonusRuns)
      .where(eq(bonusRuns.id, request.entityId));
    if (!run || run.status !== 'approving') return;
    await move(session, run, 'draft', { sentBackComment: comment ?? 'Sent back.' }, 'sent_back');
  };
  defineApprovalEntity({
    entityType: BONUS_ENTITY,
    readPermission: p['settlements.bonus.read'],
    subject: 'none',
    noSubjectReason:
      'a bonus run covers everyone eligible in a legal entity for a year, not one person; its preparer is the maker and cannot approve it',
    onApproved: async ({ session, trusted, request }) => {
      const [run] = await trusted.tx
        .select()
        .from(bonusRuns)
        .where(eq(bonusRuns.id, request.entityId))
        .for('update');
      if (!run || run.status !== 'approving')
        throw new ConflictError('errors.settlements.notApproving');
      if (run.preparedBy === session.actor.userId)
        throw new AccessDeniedError('errors.settlements.ownBonusRun');
      await move(
        session,
        run,
        'approved',
        {
          approvedBy: session.actor.userId,
          approvedAt: clockNow(),
          approvedDigest: keyedHash(session.actor.orgId, {
            totals: run.totalsEnc,
            fingerprint: run.fingerprint,
          }),
        },
        'approved',
      );
    },
    onRejected: back,
    onSentBack: back,
    onWithdrawn: back,
  });
}

// ---------------------------------------------------------------------------------------------
// Reads

export interface BonusRunListRow {
  id: string;
  legalEntityId: string;
  entityName: string;
  yearFrom: string;
  yearTo: string;
  ratePercent: string;
  exGratia: boolean;
  payMonth: string;
  dueOn: string | null;
  status: BonusRunStatus;
  personCount: number;
  eligibleCount: number;
  paidOn: string | null;
}

export async function listBonusRuns(s: ScopedSession): Promise<BonusRunListRow[]> {
  require_(s, p['settlements.bonus.read']);
  const scope = await s.where(bonusRunsResource, p['settlements.bonus.read']);
  const rows = await s.tx
    .select({ run: bonusRuns, entity: legalEntities.legalName })
    .from(bonusRuns)
    .innerJoin(legalEntities, eq(legalEntities.id, bonusRuns.legalEntityId))
    .where(scope)
    .orderBy(desc(bonusRuns.yearFrom), asc(legalEntities.legalName));
  return rows.map(({ run, entity }) => ({
    id: run.id,
    legalEntityId: run.legalEntityId,
    entityName: entity,
    yearFrom: run.yearFrom,
    yearTo: run.yearTo,
    ratePercent: run.ratePercent,
    exGratia: run.exGratia,
    payMonth: run.payMonth,
    dueOn: run.dueOn,
    status: run.status as BonusRunStatus,
    personCount: run.personCount,
    eligibleCount: run.eligibleCount,
    paidOn: run.paidOn,
  }));
}

export interface BonusRegisterRow {
  personId: string;
  name: string;
  outcome: 'eligible' | 'ex_gratia' | 'excluded';
  exclusion: string | null;
  months: number;
  daysWorked: string;
  /** Paise as text; null while masked (reveal with a reason). */
  bonusWages: string | null;
  rateApplied: string;
  bonus: string | null;
  exGratiaWages: string | null;
  exGratia: string | null;
  paid: boolean;
  /**
   * WP-39: the payroll run that paid the row (its kind and pay month; its id and name only for a
   * viewer who may read that run), so the register says which run paid it; null while unpaid. A
   * settlement's payment names the run that paid it.
   */
  paidIn: { runId: string | null; kind: string; month: string; label: string | null } | null;
  /**
   * A leaver whose final settlement paid this year's bonus: what it paid (paise as text, null while
   * masked), at which rate, and the shortfall against the declared rate's bonus (zero when none).
   */
  atExit: { bonus: string | null; ratePercent: string; shortfall: string | null } | null;
}

export interface BonusRunView extends BonusRunListRow {
  stale: boolean;
  sentBackComment: string | null;
  preparedBy: string | null;
  approvedBy: string | null;
  can: { compute: boolean; send: boolean; approve: boolean; cancel: boolean };
  /** `bonus` / `exGratia` are null when they are one person's figure and nothing was revealed. */
  totals: {
    bonus: string | null;
    exGratia: string | null;
    people: number;
    eligible: number;
    exGratiaPeople: number;
  } | null;
  register: BonusRegisterRow[];
  minimumRate: string;
  maximumRate: string;
  revealed: boolean;
  /** The pay month ends after the statutory pay-by date. */
  payLate: boolean;
  minimumWageUnknown: number;
  /** Approved runs: each payable row not yet paid, its claimant or the action that pays it. */
  unpaid: BonusUnpaidRow[];
}

/** A bonus run with its eligibility list and register (figures; the opening is audited). */
export async function getBonusRun(
  s: ScopedSession,
  input: { runId: string; reveal?: { reason: string } | undefined },
): Promise<BonusRunView> {
  require_(s, p['settlements.bonus.read']);
  const run = await loadRun(s, input.runId);
  const reason = input.reveal?.reason.trim() ?? null;
  if (reason !== null && (reason.length < 3 || reason.length > 200))
    throw new ValidationError('errors.settlements.revealReason');
  await s.audit({
    action: reason ? 'settlements.bonus_run.revealed' : 'settlements.bonus_run.opened',
    entityType: AUDIT.bonusRun,
    entityId: run.id,
    ...(reason ? { metadata: { reason } } : {}),
  });
  // Each person's wages, bonus and ex-gratia stay masked unless revealed with a reason.
  const shown = (v: bigint | undefined) => (reason ? (v ?? 0n).toString() : null);
  const [entity] = await s.tx
    .select({ name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.id, run.legalEntityId));
  const people = await s.tx
    .select()
    .from(bonusRunPeople)
    .where(eq(bonusRunPeople.runId, run.id))
    .orderBy(asc(bonusRunPeople.personId));
  const names = await personNames(
    trustedSession(s),
    people.map((x) => x.personId),
  );
  const users = await userNames(trustedSession(s), [run.preparedBy, run.approvedBy]);
  const paidRunIds = [...new Set(people.flatMap((x) => (x.paidRunId ? [x.paidRunId] : [])))];
  const paidRuns = new Map(
    (paidRunIds.length
      ? await trustedSession(s)
          .tx.select()
          .from(payrollRuns)
          .where(inArray(payrollRuns.id, paidRunIds))
      : []
    ).map((r) => [r.id, r]),
  );
  // The paying run's id and name only for whoever may read it (as `unpaid.ts` does for claims).
  const readableRuns = new Set<string>();
  for (const r of paidRuns.values())
    if (await s.allows(runsResource, 'payroll.run.read', r)) readableRuns.add(r.id);
  const register: BonusRegisterRow[] = [];
  for (const person of people) {
    const o = person.resultEnc
      ? await unsealJson<BonusPersonOutcome>(s, SEAL.bonusPerson, person.resultEnc)
      : null;
    register.push({
      personId: person.personId,
      name: names.get(person.personId) ?? '',
      outcome: person.outcome as BonusRegisterRow['outcome'],
      exclusion: person.exclusion,
      months: o?.months.length ?? 0,
      daysWorked: o?.daysWorked ?? '0',
      bonusWages: shown(o?.yearBonusWages),
      rateApplied: o?.rateApplied ?? '0',
      bonus: shown(o?.bonus),
      exGratiaWages: shown(o?.exGratiaWages),
      exGratia: shown(o?.exGratia),
      paid: person.paidRunId !== null,
      paidIn: (() => {
        const r = person.paidRunId ? paidRuns.get(person.paidRunId) : undefined;
        if (!r) return null;
        const open = readableRuns.has(r.id);
        return {
          runId: open ? r.id : null,
          kind: r.kind,
          month: r.periodFrom,
          label: open ? r.label : null,
        };
      })(),
      atExit: o?.paidAtExit
        ? {
            bonus: shown(BigInt(o.paidAtExit.bonus)),
            ratePercent: o.paidAtExit.ratePercent,
            shortfall: shown(
              BigInt(o.bonus) > BigInt(o.paidAtExit.bonus)
                ? BigInt(o.bonus) - BigInt(o.paidAtExit.bonus)
                : 0n,
            ),
          }
        : null,
    });
  }
  register.sort((a, b) => a.name.localeCompare(b.name));
  const unpaid = await bonusUnpaid(s, run, people, names);
  const totals = run.totalsEnc
    ? await unsealJson<BonusTotals>(s, SEAL.bonusTotals, run.totalsEnc)
    : null;
  const isStale = can(s, p['settlements.bonus.prepare']) ? await stale(s, run) : false;
  const limits = await bonusLimits(s, { yearTo: run.yearTo });
  const me = s.actor.userId;
  return {
    id: run.id,
    legalEntityId: run.legalEntityId,
    entityName: entity?.name ?? '',
    yearFrom: run.yearFrom,
    yearTo: run.yearTo,
    ratePercent: run.ratePercent,
    exGratia: run.exGratia,
    payMonth: run.payMonth,
    dueOn: run.dueOn,
    status: run.status as BonusRunStatus,
    personCount: run.personCount,
    eligibleCount: run.eligibleCount,
    paidOn: run.paidOn,
    stale: isStale,
    sentBackComment: run.sentBackComment,
    preparedBy: run.preparedBy ? (users.get(run.preparedBy) ?? null) : null,
    approvedBy: run.approvedBy ? (users.get(run.approvedBy) ?? null) : null,
    can: {
      compute: run.status === 'draft' && can(s, p['settlements.bonus.prepare']),
      send:
        run.status === 'draft' &&
        can(s, p['settlements.bonus.prepare']) &&
        !isStale &&
        !!run.computedAt,
      approve:
        run.status === 'approving' &&
        can(s, p['settlements.bonus.approve']) &&
        run.preparedBy !== me,
      cancel: run.status === 'draft' && can(s, p['settlements.bonus.prepare']),
    },
    totals: totals
      ? {
          bonus: aggregateShown(totals.bonus, totals.eligible, reason !== null),
          exGratia: aggregateShown(totals.exGratia, totals.exGratiaPeople, reason !== null),
          people: totals.people,
          eligible: totals.eligible,
          exGratiaPeople: totals.exGratiaPeople,
        }
      : null,
    register,
    minimumRate: limits.minimumRate,
    maximumRate: limits.maximumRate,
    revealed: reason !== null,
    payLate: payMonthLate(run.payMonth, run.dueOn),
    minimumWageUnknown: totals?.minimumWageUnknown ?? 0,
    unpaid,
  };
}

/** Legal entities the caller may run bonus for, and the last ended accounting year. */
export async function bonusRunOptions(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<{ entities: { id: string; name: string }[]; lastYear: { from: string; to: string } }> {
  require_(s, p['settlements.bonus.prepare']);
  const book = await rulesBook(s);
  const today = await orgToday(s, options.now);
  const current = bonusYear(book, today);
  const last = bonusYear(book, `${Number(current.from.slice(0, 4)) - 1}${current.from.slice(4)}`);
  const rows = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.active, true)))
    .orderBy(asc(legalEntities.legalName));
  return { entities: rows, lastYear: last };
}
