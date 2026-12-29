import { and, asc, eq, gte, inArray, lte, ne, sql } from '@solarhr/db/orm';
import {
  payrollHolds,
  payrollRunEvents,
  payrollRunPeople,
  payrollRuns,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  loadActor,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  computeEmployee,
  computeRun,
  fromJson,
  salaryTaxCalculator,
  toJson,
  type EmployeeInput,
  type EmployeeResult,
  type RunResult,
  type StatutorySettings,
} from '@solarhr/payroll';
import type { RuleBook, Scope } from '@solarhr/rules';
import { computeCompleteness } from '@solarhr/module-people';
import { AFTER_EXIT_PACK, AUDIT, COUNTRY, SEAL } from './constants';
import { policyBook } from './policy';
import { notThroughPayroll } from './former-checks';
import { taxDeclarationSource } from './declarations';
import {
  appliedRegime,
  openingMonthsOf,
  openingStandings,
  type PersonOpening,
} from './opening-facts';
import { can, require_, seal, today } from './context';
import { now as clockNow } from './clock';
import {
  attendancePeriodOf,
  compensationOf,
  keyedHash,
  loadEarlier,
  taxMonthArgs,
  taxMonthFactsOf,
  type TaxMonthFacts,
  loadEnv,
  loadFormerMembers,
  loadMembers,
  loadOneOffs,
  loadRun,
  openingArgs,
  taxFactsOf,
  timeFactsOf,
  type FormerMember,
  type Member,
  type OneOffs,
  type RowExtras,
  type RunEnv,
  type RunRow,
} from './gather';
import { payrollRunPermissions as p } from './permissions';
import { lockRunRow, paysRelease } from './release-check';
import {
  assembleInput,
  endedMark,
  isRecurringSource,
  fullMonthInput,
  monthOf,
  priceExtras,
  salaryKeyOf,
  sumRun,
  withoutHistory,
  type EarlierRow,
  type Fingerprint,
  type TotalsRow,
} from './pure';
import { codesNoLongerOwed } from './sources';
import { absenceMarkers } from './absence-checks';

/*
 * Compute. A draft run is computed by a job: for each person the input is built from the modules,
 * the engine is called for the whole group, and the exact input, the result and the rule versions
 * used are stored sealed (salary data). Progress is written as it goes so the screen can show it.
 * Recompute is allowed only in draft. Nothing here puts an amount in a log, an audit entry or the job
 * payload (which is a run id only).
 */

export interface ComputeSummary {
  people: number;
  blocked: number;
}

const errorCode = (error: unknown): string =>
  error instanceof AccessDeniedError
    ? 'errors.core.accessDenied'
    : error instanceof Error && error.message.startsWith('errors.')
      ? error.message
      : 'errors.payrollRun.computeFailed';

async function event(
  s: ScopedSession,
  runId: string,
  action: string,
  extra: { from?: string; to?: string; comment?: string | null } = {},
  at?: Date,
) {
  await s.tx.insert(payrollRunEvents).values({
    orgId: s.actor.orgId,
    runId,
    action,
    fromStatus: extra.from ?? null,
    toStatus: extra.to ?? null,
    actorId: s.actor.userId,
    comment: extra.comment ?? null,
    ...(at ? { at } : {}),
  });
}
export { event as writeRunEvent };

/** Who a locked run of the pay group has already paid the run's month in full. */
export async function paidInFull(
  s: ScopedSession,
  run: Pick<RunRow, 'payGroupId' | 'periodFrom'>,
): Promise<Set<string>> {
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRuns.payGroupId, run.payGroupId),
        eq(payrollRuns.periodFrom, run.periodFrom),
        inArray(payrollRuns.status, ['locked', 'paid']),
        eq(payrollRunPeople.mode, 'full'),
        sql`${payrollRunPeople.state} <> 'excluded'`,
      ),
    );
  return new Set(rows.map((r) => r.personId));
}

/** Adds the people the pay group pays for this period who are not yet in the run (new joiners, late additions). */
export async function syncRunPeople(s: ScopedSession, run: RunRow): Promise<number> {
  if (run.kind === 'off_cycle') return 0;
  const members = await loadMembers(s, run);
  const have = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  const haveIds = new Set(have.map((h) => h.personId));
  const paidBefore = run.kind === 'supplementary' ? await paidInFull(s, run) : new Set<string>();
  const fresh = members.filter((m) => !haveIds.has(m.personId) && !paidBefore.has(m.personId));
  if (fresh.length === 0) return 0;
  if (run.kind === 'supplementary') await listAsLeftOut(s, run, fresh);
  else await trustedInsert(s, run, fresh, 'full');
  return fresh.length;
}

/**
 * A supplementary run lists whoever no run has paid the month yet and pays none of them until HR
 * includes them, so someone left out on purpose stays left out. Each row says why it is there.
 */
async function listAsLeftOut(s: ScopedSession, run: RunRow, members: readonly Member[]) {
  const left = await s.tx
    .select({ personId: payrollRunPeople.personId, reason: payrollRunPeople.reason })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRuns.payGroupId, run.payGroupId),
        eq(payrollRuns.periodFrom, run.periodFrom),
        eq(payrollRuns.kind, 'regular'),
        inArray(payrollRuns.status, ['locked', 'paid']),
        eq(payrollRunPeople.state, 'excluded'),
      ),
    );
  const why = new Map(left.map((r) => [r.personId, r.reason]));
  await s.tx.insert(payrollRunPeople).values(
    members.map((m) => {
      const said = why.get(m.personId);
      return {
        orgId: s.actor.orgId,
        runId: run.id,
        personId: m.personId,
        employmentId: m.employmentId,
        legalEntityId: run.legalEntityId,
        state: 'excluded' as const,
        reason: (said
          ? `Left out of the regular run: ${said}`
          : 'Not in the regular run of this month'
        ).slice(0, 300),
        mode: 'full' as const,
      };
    }),
  );
}

/**
 * The people of a run for whom another locked run of the month already holds a full row. A run takes in
 * whoever no locked run had paid then, so two drafts for one month can both hold a person, and a
 * full row pays the whole month again.
 */
export async function paidElsewhere(
  s: ScopedSession,
  run: Pick<RunRow, 'id' | 'legalEntityId' | 'periodFrom'>,
  rows: readonly RunPersonRow[],
): Promise<string[]> {
  const full = rows.filter((r) => r.mode === 'full' && r.state !== 'excluded');
  if (full.length === 0) return [];
  // By person: a seat move between two runs of a month changes the employment row, not who is paid.
  const paid = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(
          payrollRunPeople.personId,
          full.map((r) => r.personId),
        ),
        ne(payrollRuns.id, run.id),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        eq(payrollRuns.periodFrom, run.periodFrom),
        inArray(payrollRuns.status, ['locked', 'paid']),
        eq(payrollRunPeople.mode, 'full'),
        ne(payrollRunPeople.state, 'excluded'),
      ),
    );
  const done = new Set(paid.map((r) => r.personId));
  return full.filter((r) => done.has(r.personId)).map((r) => r.personId);
}

export async function trustedInsert(
  s: ScopedSession,
  run: Pick<RunRow, 'id' | 'legalEntityId'>,
  members: readonly Member[],
  mode: 'full' | 'one_off',
): Promise<void> {
  if (members.length === 0) return;
  await s.tx.insert(payrollRunPeople).values(
    members.map((m) => ({
      orgId: s.actor.orgId,
      runId: run.id,
      personId: m.personId,
      employmentId: m.employmentId,
      legalEntityId: run.legalEntityId,
      state: 'included' as const,
      mode,
    })),
  );
}

/** Asks for the run to be computed. The job (worker) does the work; the screen watches the progress. Needs `payroll.run.prepare`. */
export async function queueCompute(
  s: ScopedSession,
  input: { runId: string },
  options: { now?: Date } = {},
): Promise<RunRow> {
  require_(s, p['payroll.run.prepare']);
  // The run's lock: queueing excludes every writer of its people (and a send) until it commits; the
  // compute itself then runs without it (see `runCompute`).
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState === 'queued' || run.computeState === 'running')
    throw new ConflictError('errors.payrollRun.computing');
  if (run.kind !== 'off_cycle') {
    const period = await attendancePeriodOf(s, run);
    if (!period || period.status !== 'closed')
      throw new ConflictError('errors.payrollRun.attendanceNotClosed');
  }
  await syncRunPeople(s, run);
  const [counted] = await s.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.runId, run.id),
        sql`${payrollRunPeople.state} <> 'excluded'`,
        sql`${payrollRunPeople.mode} <> 'release'`,
      ),
    );
  const [updated] = await s.tx
    .update(payrollRuns)
    .set({
      computeState: 'queued',
      computeDone: 0,
      computeTotal: counted?.n ?? 0,
      computeError: null,
      computedBy: s.actor.userId,
    })
    .where(eq(payrollRuns.id, run.id))
    .returning();
  await event(s, run.id, 'compute_queued');
  await s.audit({
    action: 'payroll.run.compute_queued',
    entityType: AUDIT.run,
    entityId: run.id,
    after: { computeState: 'queued' },
  });
  void options;
  return updated!;
}

const PROGRESS_EVERY = 5;

async function progress(db: Database, orgId: string, runId: string, done: number): Promise<void> {
  await withScope(db, systemActor(orgId), async (t) => {
    await t.tx.update(payrollRuns).set({ computeDone: done }).where(eq(payrollRuns.id, runId));
  });
}

/**
 * Held by a compute for as long as its transaction lives: a run left `running` with this lock free
 * belongs to a worker that died.
 */
export const computeLock = (runId: string) =>
  sql`hashtextextended(${`payroll.compute:${runId}`}, 0)`;

/** How long a claimed run is left alone: a claim takes the lock only once its compute has begun. */
export const COMPUTE_ABANDONED_AFTER_MINUTES = 10;

/**
 * Takes back runs a dead worker left `running`. The first time, the run goes back in the queue. A
 * compute left a second time is as likely as not what kills the worker: it is marked failed, so HR
 * can try again or cancel, and the worker is not taken down for ever.
 */
async function requeueAbandoned(db: Database): Promise<void> {
  const old = sql`${payrollRuns.updatedAt} < now() - make_interval(mins => ${COMPUTE_ABANDONED_AFTER_MINUTES})`;
  const left = await db
    .select({ id: payrollRuns.id, orgId: payrollRuns.orgId })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.computeState, 'running'), eq(payrollRuns.status, 'draft'), old));
  for (const run of left) {
    await withScope(db, systemActor(run.orgId), async (t) => {
      const free = await t.tx.execute<{ free: boolean }>(
        sql`select pg_try_advisory_xact_lock(${computeLock(run.id)}) as free`,
      );
      if (!free.rows[0]?.free) return;
      // Counted since the calculation was last asked for: HR asking again starts afresh.
      const earlier = await t.tx.execute<{ n: number }>(sql`
        select count(*)::int as n from payroll_run_events
         where run_id = ${run.id}::uuid and action = 'compute_requeued'
           and at > coalesce((select max(at) from payroll_run_events
                               where run_id = ${run.id}::uuid and action = 'compute_queued'),
                             '-infinity')`);
      const again = (earlier.rows[0]?.n ?? 0) === 0;
      const next = again ? 'queued' : 'failed';
      const back = await t.tx
        .update(payrollRuns)
        .set({
          computeState: next,
          computeDone: 0,
          computeError: again ? null : 'errors.payrollRun.computeStopped',
        })
        // The age again: another sweep may have taken it back and claimed it since the read, and
        // its compute may not hold the lock yet.
        .where(and(eq(payrollRuns.id, run.id), eq(payrollRuns.computeState, 'running'), old))
        .returning({ id: payrollRuns.id });
      if (back.length === 0) return;
      if (again) await event(t, run.id, 'compute_requeued');
      await t.audit({
        action: again ? 'payroll.run.compute_requeued' : 'payroll.run.compute_failed',
        entityType: AUDIT.run,
        entityId: run.id,
        before: { computeState: 'running' },
        after: again
          ? { computeState: next }
          : { computeState: next, code: 'errors.payrollRun.computeStopped' },
      });
    });
  }
}

/**
 * Computes a queued run (the job). The run must already be claimed (`computeState = 'running'`).
 * Works under the session of the person who asked, with only the extra grants each read needs.
 */
export async function runCompute(
  db: Database,
  input: { orgId: string; runId: string },
  options: { now?: Date } = {},
): Promise<ComputeSummary> {
  const at = options.now ?? clockNow();
  try {
    const [row] = await withScope(db, systemActor(input.orgId), (t) =>
      t.tx.select().from(payrollRuns).where(eq(payrollRuns.id, input.runId)),
    ).then((rows) => rows);
    if (!row?.computedBy) throw new Error('errors.payrollRun.computeFailed');
    const actor = await loadActor(db, { orgId: input.orgId, userId: row.computedBy });
    return await withScope(db, actor, async (s) => {
      require_(s, p['payroll.run.prepare']);
      await s.tx.execute(sql`select pg_advisory_xact_lock(${computeLock(input.runId)})`);
      const run = await loadRun(s, input.runId);
      if (run.status !== 'draft') throw new Error('errors.payrollRun.notDraft');
      const summary = await computeInTransaction(s, run, {
        at,
        onProgress: (done) => progress(db, input.orgId, input.runId, done),
      });
      return summary;
    });
  } catch (error) {
    await withScope(db, systemActor(input.orgId), async (t) => {
      await t.tx
        .update(payrollRuns)
        .set({ computeState: 'failed', computeError: errorCode(error) })
        .where(eq(payrollRuns.id, input.runId));
      await t.audit({
        action: 'payroll.run.compute_failed',
        entityType: AUDIT.run,
        entityId: input.runId,
        after: { code: errorCode(error) },
      });
    });
    throw error;
  }
}

/** Claims every queued run and computes it, one after another. The worker calls this; so do browser tests. */
export async function runComputeSweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<{ computed: number; failed: number }> {
  await requeueAbandoned(db);
  const queued = await db
    .select({ id: payrollRuns.id, orgId: payrollRuns.orgId })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.computeState, 'queued'), eq(payrollRuns.status, 'draft')))
    .orderBy(asc(payrollRuns.updatedAt));
  let computed = 0;
  let failed = 0;
  for (const run of queued) {
    const claimed = await db
      .update(payrollRuns)
      .set({ computeState: 'running' })
      .where(
        and(
          eq(payrollRuns.id, run.id),
          eq(payrollRuns.computeState, 'queued'),
          eq(payrollRuns.status, 'draft'),
        ),
      )
      .returning({ id: payrollRuns.id });
    if (claimed.length === 0) continue;
    try {
      await runCompute(db, { orgId: run.orgId, runId: run.id }, options);
      computed += 1;
    } catch {
      failed += 1;
    }
  }
  return { computed, failed };
}

interface BuiltRow {
  row: typeof payrollRunPeople.$inferSelect;
  member: Member | null;
  input: EmployeeInput | null;
  extras: RowExtras | null;
  problems: string[];
  paySignature: string;
  sourceSignature: string;
}

/** Builds every person's input from the modules. Shared by compute and the stale test. */
export async function buildRows(
  s: ScopedSession,
  run: RunRow,
  env: RunEnv,
  rows: readonly (typeof payrollRunPeople.$inferSelect)[],
  onProgress?: (done: number) => Promise<void>,
): Promise<{
  built: BuiltRow[];
  members: Member[];
  declarations: Record<string, string>;
  opening: Record<string, string>;
}> {
  const members = await loadMembers(s, run);
  const byPerson = new Map(members.map((m) => [m.personId, m]));
  const todo = rows.filter((r) => r.state !== 'excluded' && r.mode !== 'release');
  const former = await afterExitBasis(s, run, todo, byPerson);
  const oneOffs = await loadOneOffs(s, run, sourcePeople(todo, former), { purpose: 'compute' });
  const earlier = await loadEarlier(
    s,
    run,
    todo.filter((r) => !r.afterExit).map((r) => r.personId),
  );
  // WP-39 (decided): a payment after exit counts this legal entity's own pay and tax only, since each
  // employer deducts on what it paid. Regular runs read every entity (a question with the CA).
  const earlierAfterExit = await loadEarlier(
    s,
    run,
    todo.filter((r) => r.afterExit).map((r) => r.personId),
    { legalEntityId: run.legalEntityId },
  );
  // Tax first year (missing month): months the person's own pay group locked without them, and
  // months in no pay group; after exit, this legal entity's only (as its year to date).
  const taxMonths = await taxMonthFactsOf(
    s,
    run,
    env.taxYear,
    todo.filter((r) => !r.afterExit).map((r) => r.personId),
  );
  const taxMonthsAfterExit = await taxMonthFactsOf(
    s,
    run,
    env.taxYear,
    todo.filter((r) => r.afterExit).map((r) => r.personId),
    { legalEntityId: run.legalEntityId },
  );
  const noLongerOwed = await codesNoLongerOwed(s, earlier.values());
  const orgId = s.actor.orgId;
  // Read before the inputs: a declaration that changes while the run is computed leaves it stale.
  const declarations = await declarationMarks(
    s,
    env,
    todo.map((r) => r.personId),
  );
  const { standings, afterExitStandings, marks: opening } = await openingFacts(s, env, run, todo);
  const out: BuiltRow[] = [];
  let done = 0;
  for (const row of todo) {
    done += 1;
    if (row.afterExit) {
      out.push(
        await buildAfterExit(s, row, run, env, former.get(row.personId)!, {
          earlier: earlierAfterExit.get(row.personId) ?? [],
          oneOffs: oneOffs.get(row.personId),
          opening: afterExitStandings.get(row.personId),
          taxMonths: taxMonthsAfterExit.get(row.personId),
        }),
      );
      if (onProgress && done % PROGRESS_EVERY === 0) await onProgress(done);
      continue;
    }
    const member = byPerson.get(row.personId) ?? null;
    if (!member) {
      out.push({
        row,
        member,
        input: null,
        extras: null,
        problems: ['NOT_EMPLOYED_IN_PERIOD'],
        paySignature: '',
        sourceSignature: '',
      });
      continue;
    }
    const comp = await compensationOf(s, run, member.employmentId);
    const mine = earlier.get(row.personId) ?? [];
    const paySignature = paySignatureOf(orgId, comp, member, recordedTo(env, row));
    const extra: OneOffs = oneOffs.get(row.personId) ?? {
      earnings: [],
      deductions: [],
      adjustments: [],
      sources: [],
    };
    const sourceSignature = keyedHash(orgId, extra.sources);
    const standing = standings.get(row.personId);
    // Tax is never worked out on part of a year: with earlier months unaccounted for there is no
    // input and so no result (holding the person does not lift this).
    const unaccounted = openingProblem(standing);
    if (comp.problems.length > 0 || !comp.statutory || unaccounted) {
      out.push({
        row,
        member,
        input: null,
        extras: null,
        problems: [...comp.problems, ...(unaccounted ? [unaccounted] : [])],
        paySignature,
        sourceSignature,
      });
      continue;
    }
    const mode = row.mode === 'one_off' ? 'one_off' : 'full';
    const range =
      mine.length > 0
        ? mine.reduce((a, b) => (a.input.period.from < b.input.period.from ? a : b))
        : null;
    const salaryRange = range
      ? (await compensationOf(s, run, member.employmentId, { from: range.input.period.from }))
          .salary
      : comp.salary;
    const tf =
      run.kind === 'off_cycle' || mode === 'one_off' ? null : await timeFactsOf(s, env, member);
    const before = standing ? await openingMonthsOf(s, standing) : [];
    const tax = await taxFactsOf(s, env, member, run, {
      ifWithheld: 'default',
      openingRegime: appliedRegime(before),
    });
    // A declaration the database will not show this caller blocks the person, by name; it is never
    // worked as if nothing had been declared.
    if (tax.withheld) {
      out.push({
        row,
        member,
        input: null,
        extras: null,
        problems: ['DECLARATION_WITHHELD'],
        paySignature,
        sourceSignature,
      });
      continue;
    }
    const assembled = assembleInput({
      mode,
      period: { from: run.periodFrom, to: run.periodTo, payDate: run.payDate },
      employeeId: member.employmentId,
      joiningDate: member.joiningDate,
      exitDate: member.exitDate,
      scope: comp.scope,
      salary: comp.salary,
      salaryRange,
      statutory: comp.statutory,
      time: tf?.time ?? null,
      policy: env.policy.policy,
      tax,
      taxYear: env.taxYear,
      esiPeriodNumber: env.esiPeriodNumber,
      earlier: mine,
      opening: openingArgs(env, before),
      legalEntityId: run.legalEntityId,
      ...taxMonthArgs(taxMonths.get(row.personId)),
      noLongerOwed,
      oneOffEarnings: extra.earnings,
      deductions: extra.deductions,
      skipMonthlyLevies: env.policy.offCyclePtExempt,
    });
    const att = env.attendance.period;
    // A month brought in was paid outside, overtime and holiday work with it: none is priced, and
    // nothing its monthly sources ask for is taken.
    const outside = assembled.notes.paidOutside;
    const extras: RowExtras = {
      format: 'solarhr.payroll-run-extras/1',
      historyRefs: assembled.notes.historyRefs,
      reversalsApplied: assembled.notes.reversalsApplied,
      unplaced: assembled.notes.unplaced,
      sources: outside ? extra.sources.filter((x) => !isRecurringSource(x.key)) : extra.sources,
      adjustments: extra.adjustments,
      priced: [],
      time: {
        attendanceFrom: att?.fromDate ?? null,
        attendanceTo: att?.toDate ?? null,
        inSnapshot: tf?.inSnapshot ?? false,
        daysAfterCutOff: 0,
        overtimeMinutes: outside ? 0 : (tf?.overtimeMinutes ?? 0),
        holidayClaims: outside ? 0 : (tf?.holidayClaims ?? 0),
        lateLop: tf?.time?.lateLop ?? [],
        reversals: tf?.time?.reversals ?? [],
      },
      notes: [],
      ...(assembled.notes.openingMonths.length > 0 ? { broughtIn: true } : {}),
    };
    out.push({
      row,
      member,
      input: assembled.input,
      extras,
      problems: [],
      paySignature,
      sourceSignature,
    });
    if (onProgress && done % PROGRESS_EVERY === 0) await onProgress(done);
  }
  return { built: out, members, declarations, opening };
}

/** Why no tax may be worked out for a person, as far as the months paid before go; null if it may. */
function openingProblem(person: PersonOpening | undefined): string | null {
  if (person?.withheld) return 'OPENING_PAY_WITHHELD';
  return person?.standing.state === 'missing' ? 'OPENING_PAY_MISSING' : null;
}

/**
 * Where the run's people stand on the months paid before this product paid them: the same for a
 * compute and its stale test. A payment after exit counts its own legal entity's pay only, here as
 * for the product's own rows. `marks`: the approved versions read, so that a new one is noticed.
 */
async function openingFacts(
  s: ScopedSession,
  env: RunEnv,
  run: RunRow,
  todo: readonly RunPersonRow[],
) {
  const ask = { taxYear: env.taxYear, runMonth: monthOf(run.periodFrom) };
  const standings = await openingStandings(s, {
    ...ask,
    personIds: todo.filter((r) => !r.afterExit).map((r) => r.personId),
  });
  const afterExitStandings = await openingStandings(s, {
    ...ask,
    personIds: todo.filter((r) => r.afterExit).map((r) => r.personId),
    ownEntity: run.legalEntityId,
  });
  const marks: Record<string, string> = Object.fromEntries(
    [...standings, ...afterExitStandings]
      .filter(([, o]) => o.covers.length > 0)
      .map(([personId, o]) => [
        personId,
        o.covers
          .map((c) => c.id)
          .sort()
          .join(','),
      ]),
  );
  return { standings, afterExitStandings, marks };
}

/** The registered declaration source's markers for the run's tax year (empty without one). */
async function declarationMarks(
  s: ScopedSession,
  env: RunEnv,
  personIds: readonly string[],
): Promise<Record<string, string>> {
  const source = taxDeclarationSource();
  const { start, label } = env.taxYear;
  if (!source || label === null || personIds.length === 0) return {};
  return Object.fromEntries(await source.signatures(s, { personIds, taxYear: { start, label } }));
}

/** The end of the attendance a row reads: none for a one-off row, which reads no attendance. */
const recordedTo = (env: RunEnv, row: { mode: string }): string | null =>
  row.mode === 'one_off' ? null : (env.attendance.period?.toDate ?? null);

/** What a person's pay is worked out from, as a keyed hash: the same for a compute and a later look. */
export function paySignatureOf(
  orgId: string,
  comp: Awaited<ReturnType<typeof compensationOf>>,
  member: Pick<Member, 'joiningDate' | 'exitDate' | 'dateOfBirth'>,
  attendanceTo: string | null,
): string {
  return keyedHash(orgId, {
    comp: {
      scope: comp.scope,
      salary: comp.salary,
      statutory: comp.statutory,
      problems: comp.problems,
    },
    member: {
      j: member.joiningDate,
      x: member.exitDate,
      b: member.dateOfBirth,
      ...endedMark(member.exitDate, attendanceTo),
    },
  });
}

export async function fingerprintOf(
  s: ScopedSession,
  run: RunRow,
  env: RunEnv,
  rows: readonly (typeof payrollRunPeople.$inferSelect)[],
  built: readonly BuiltRow[],
  members: readonly Member[],
  declarations: Record<string, string>,
  opening: Record<string, string> = {},
): Promise<Fingerprint> {
  const absences = await absenceMarkers(s, run, rows);
  const adjustments = await s.tx.execute<{ id: string }>(
    sql`select id from payroll_adjustments where org_id = ${s.actor.orgId}::uuid and run_id = ${run.id}::uuid and status = 'approved'`,
  );
  const holds = await s.tx
    .select({ id: payrollHolds.id })
    .from(payrollHolds)
    .where(and(eq(payrollHolds.runId, run.id), eq(payrollHolds.status, 'approved')));
  return {
    v: 1,
    snapshot: {
      periodId: env.attendance.period?.id ?? null,
      version: env.attendance.period?.currentVersion ?? null,
      status: env.attendance.period?.status ?? null,
    },
    decisions: rows
      .map((r) => `${r.personId}:${r.state}:${r.mode}:${r.releasesRowId ?? ''}`)
      .sort(),
    adjustments: adjustments.rows.map((r) => r.id).sort(),
    holds: holds.map((h) => h.id).sort(),
    pay: Object.fromEntries(built.map((b) => [b.row.personId, b.paySignature])),
    sources: Object.fromEntries(built.map((b) => [b.row.personId, b.sourceSignature])),
    members: members.map((m) => m.personId).sort(),
    policy: [...env.policy.versionIds].sort(),
    ...(Object.keys(absences).length > 0 ? { absences } : {}),
    ...(Object.keys(declarations).length > 0 ? { declarations } : {}),
    ...(Object.keys(opening).length > 0 ? { opening } : {}),
  };
}

async function computeInTransaction(
  s: ScopedSession,
  run: RunRow,
  options: { at: Date; onProgress: (done: number) => Promise<void> },
): Promise<ComputeSummary> {
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)))
    .orderBy(asc(payrollRunPeople.createdAt), asc(payrollRunPeople.id));
  const env = await loadEnv(s, run, { withSnapshot: run.kind !== 'off_cycle' });
  if (run.kind !== 'off_cycle' && !env.attendance.payable)
    throw new Error('errors.payrollRun.attendanceNotClosed');
  const { built, members, declarations, opening } = await buildRows(
    s,
    run,
    env,
    rows,
    options.onProgress,
  );

  // First pass for people with overtime or holiday work: price them from their ordinary monthly wage (a full month on the same pay).
  const calculator = { taxCalculator: salaryTaxCalculator };
  for (const b of built) {
    if (!b.input || !b.extras) continue;
    const t = b.extras.time;
    if (t.overtimeMinutes === 0 && t.holidayClaims === 0) continue;
    const first = computeEmployee(env.book, fullMonthInput(b.input), calculator);
    const wage = first.facts.wageBases?.['ordinary_rate_wage'] ?? 0n;
    const priced = priceExtras({
      book: env.book,
      scope: b.input.scope,
      payDate: run.payDate,
      policy: env.policy.policy,
      ordinaryWage: wage,
      overtimeMinutes: t.overtimeMinutes,
      holidayClaims: t.holidayClaims,
      overtimeCategory: env.policy.overtimeCategory,
      holidayWorkCategory: env.policy.holidayWorkCategory,
    });
    b.input = {
      ...b.input,
      oneOffEarnings: [...b.input.oneOffEarnings, ...priced.map((x) => x.earning)],
    };
    b.extras.priced = priced.map((x) => ({
      code: x.earning.code,
      label: x.earning.labelKey ?? '',
      explain: x.explain,
      versionIds: x.versionIds,
    }));
  }

  const inputs = built.filter((b) => b.input).map((b) => b.input as EmployeeInput);
  const result: RunResult = computeRun(env.book, { runId: run.id, employees: inputs }, calculator);
  const byEmployee = new Map(result.employees.map((r) => [r.employeeId, r]));

  let blocked = 0;
  const nets = await releaseNets(s, rows);
  const forTotals: TotalsRow[] = [];
  for (const b of built) {
    const r = b.input ? byEmployee.get(b.input.employeeId) : undefined;
    const status = r ? r.status : 'blocked';
    if (status !== 'ok') blocked += 1;
    const issueCodes = r ? [...new Set(r.issues.map((i) => i.code))] : b.problems;
    const pricedVersions = b.extras ? b.extras.priced.flatMap((x) => x.versionIds) : [];
    await s.tx
      .update(payrollRunPeople)
      .set({
        inputEnc: b.input ? await seal(s, SEAL.input, toJson(withoutHistory(b.input))) : null,
        resultEnc: r ? await seal(s, SEAL.result, toJson(r)) : null,
        extrasEnc: b.extras ? await seal(s, SEAL.extras, toJson(b.extras)) : null,
        pinVersionIds: r ? [...new Set([...r.pin.versionIds, ...pricedVersions])].sort() : [],
        resultStatus: status,
        issueCodes,
        computedAt: options.at,
      })
      .where(eq(payrollRunPeople.id, b.row.id));
    forTotals.push({
      state: b.row.state as 'included' | 'held',
      mode: b.row.mode as 'full' | 'one_off',
      result: r ?? null,
      releasedNet: nets.get(b.row.id) ?? 0n,
    });
  }
  // Excluded people have no result; clear what an earlier compute left.
  const excluded = rows.filter((r) => r.state === 'excluded');
  for (const r of excluded)
    forTotals.push({ state: 'excluded', mode: r.mode as 'full', result: null });
  if (excluded.length > 0) {
    await s.tx
      .update(payrollRunPeople)
      .set({
        inputEnc: null,
        resultEnc: null,
        extrasEnc: null,
        resultStatus: null,
        issueCodes: [],
        pinVersionIds: [],
      })
      .where(
        inArray(
          payrollRunPeople.id,
          excluded.map((r) => r.id),
        ),
      );
  }
  for (const r of rows.filter((x) => x.mode === 'release'))
    forTotals.push({
      state: 'included',
      mode: 'release',
      result: null,
      releasedNet: nets.get(r.id) ?? 0n,
    });
  const totals = sumRun(forTotals);
  // The rules this calculation used that nobody has verified yet, by pack key (no figures): named once on the run.
  const unverifiedPacks = [
    ...new Set(
      [...byEmployee.values()]
        .flatMap((r) => r.issues)
        .filter((i) => i.code === 'RULE_UNVERIFIED' && typeof i.params['pack'] === 'string')
        .map((i) => String(i.params['pack']).split(':')[0]!),
    ),
  ].sort();
  const fingerprint = await fingerprintOf(s, run, env, rows, built, members, declarations, opening);
  await s.tx
    .update(payrollRuns)
    .set({
      computeState: 'done',
      computeDone: built.length,
      computeTotal: built.length,
      computeError: null,
      computedAt: options.at,
      attendancePeriodId: env.attendance.period?.id ?? run.attendancePeriodId,
      snapshotVersion: env.attendance.period?.currentVersion ?? null,
      fingerprint: fingerprint as unknown as Record<string, unknown>,
      totalsEnc: await seal(
        s,
        SEAL.totals,
        toJson({
          totals,
          establishments: result.establishments,
          issues: result.issues,
          pin: result.pin,
          policyVersionIds: env.policy.versionIds,
          unverifiedPacks,
        }),
      ),
      personCount: rows.filter((r) => r.state !== 'excluded').length,
    })
    .where(eq(payrollRuns.id, run.id));
  await event(s, run.id, 'computed', {}, options.at);
  await s.audit({
    action: 'payroll.run.computed',
    entityType: AUDIT.run,
    entityId: run.id,
    after: { people: built.length, blocked },
  });
  return { people: built.length, blocked };
}

/**
 * The net of a held row of an earlier run (decrypts: the caller has checked permission), counted only
 * while its hold is approved, not yet released: a release that is no longer this run's to pay carries
 * nothing, and the lock refuses it (`holdReleasedElsewhere`). Another live run cannot release the same
 * row: `payroll_rp_release_once_uq` forbids it.
 */
async function heldNet(s: ScopedSession, rowId: string): Promise<bigint> {
  const [row] = await s.tx.select().from(payrollRunPeople).where(eq(payrollRunPeople.id, rowId));
  if (!row?.resultEnc) return 0n;
  const [hold] = await s.tx
    .select({ id: payrollHolds.id })
    .from(payrollHolds)
    .where(
      and(
        eq(payrollHolds.runId, row.runId),
        eq(payrollHolds.personId, row.personId),
        eq(payrollHolds.status, 'approved'),
      ),
    );
  if (!hold) return 0n;
  const result = fromJson<EmployeeResult>(
    await getFieldCipher().decrypt(row.resultEnc, { orgId: s.actor.orgId, purpose: SEAL.result }),
  );
  return result.status === 'ok' ? result.totals.net : 0n;
}

async function releaseNets(
  s: ScopedSession,
  rows: readonly (typeof payrollRunPeople.$inferSelect)[],
): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  for (const r of rows) if (paysRelease(r)) out.set(r.id, await heldNet(s, r.releasesRowId));
  return out;
}

export { can, today, salaryKeyOf };
export type { EarlierRow };

/**
 * What the facts say now, in the form a compute records: markers and keyed hashes only. Cheaper than a
 * compute (no history, no tax, no engine). Compared with the run's stored fingerprint to tell it is stale.
 */
export async function currentFingerprint(s: ScopedSession, run: RunRow): Promise<Fingerprint> {
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  const env = await loadEnv(s, run, { withSnapshot: false });
  const members = await loadMembers(s, run);
  const byPerson = new Map(members.map((m) => [m.personId, m]));
  const todo = rows.filter((r) => r.state !== 'excluded' && r.mode !== 'release');
  const former = await afterExitBasis(s, run, todo, byPerson);
  // A read: the fingerprint is asked by the run page, the checks and the lock (never commits).
  const oneOffs = await loadOneOffs(s, run, sourcePeople(todo, former), { purpose: 'read' });
  const orgId = s.actor.orgId;
  const built: BuiltRow[] = [];
  for (const row of todo) {
    if (row.afterExit) {
      const basis = former.get(row.personId)!;
      built.push({
        row,
        member: basis.former,
        input: null,
        extras: null,
        problems: [],
        paySignature: basis.signature,
        sourceSignature: keyedHash(orgId, (oneOffs.get(row.personId) ?? { sources: [] }).sources),
      });
      continue;
    }
    const member = byPerson.get(row.personId) ?? null;
    if (!member) {
      built.push({
        row,
        member,
        input: null,
        extras: null,
        problems: [],
        paySignature: '',
        sourceSignature: '',
      });
      continue;
    }
    const comp = await compensationOf(s, run, member.employmentId);
    built.push({
      row,
      member,
      input: null,
      extras: null,
      problems: [],
      paySignature: paySignatureOf(orgId, comp, member, recordedTo(env, row)),
      sourceSignature: keyedHash(orgId, (oneOffs.get(row.personId) ?? { sources: [] }).sources),
    });
  }
  const declarations = await declarationMarks(
    s,
    env,
    todo.map((r) => r.personId),
  );
  const { marks } = await openingFacts(s, env, run, todo);
  return fingerprintOf(s, run, env, rows, built, members, declarations, marks);
}

// ---------------------------------------------------------------------------------------------
// WP-39: payments after exit

/**
 * The people of a run as the input sources see them (an after-exit row says so). An after-exit row
 * the run cannot compute (a problem in its basis: a member again, no longer a former employee, no
 * contribution settings a levy needs) is not offered at all, so no source commits to it (takes a
 * claim) for a row that will build no input: as a regular row with no employment, which the sources
 * leave out themselves.
 */
function sourcePeople(rows: readonly RunPersonRow[], former: ReadonlyMap<string, AfterExitBasis>) {
  return rows
    .filter((r) => !r.afterExit || (former.get(r.personId)?.problems.length ?? 1) === 0)
    .map((r) => ({
      personId: r.personId,
      employmentId: r.employmentId,
      ...(r.afterExit ? { afterExit: true } : {}),
    }));
}

type RunPersonRow = typeof payrollRunPeople.$inferSelect;

/** What the compute and the staleness test read for one after-exit row. */
export interface AfterExitBasis {
  former: FormerMember | null;
  comp: Awaited<ReturnType<typeof compensationOf>> | null;
  /** The settings the engine gets: the stored ones, or none-apply settings when no levy applies. */
  statutory: StatutorySettings | null;
  panOnRecord: boolean;
  /** Why the row cannot be computed (stable codes; the checks name them). */
  problems: string[];
  signature: string;
}

/**
 * For each after-exit row: still a former employee of the run's entity with the same employment
 * (else a problem: `EMPLOYED_IN_PERIOD` when they are a member again, `NOT_FORMER_EMPLOYEE`
 * otherwise), their contribution settings and scope as on their last day, and whether a PAN is
 * on record. The salary is neither read nor decrypted: a payment after exit carries none. A problem
 * blocks only when the levy it serves applies to this payment (`after_exit_payments` at the pay
 * date): a missing date of birth only when provident fund applies, missing contribution settings
 * only when any levy does. When the pack cannot be read every problem blocks (the engine names it).
 */
export async function afterExitBasis(
  s: ScopedSession,
  run: RunRow,
  rows: readonly RunPersonRow[],
  members: ReadonlyMap<string, Member>,
): Promise<Map<string, AfterExitBasis>> {
  const out = new Map<string, AfterExitBasis>();
  const mine = rows.filter((r) => r.afterExit);
  if (mine.length === 0) return out;
  const ids = mine.map((r) => r.personId);
  const formers = await loadFormerMembers(s, run, ids);
  const complete = await computeCompleteness(s, ids, { includeExited: true });
  const book = await policyBook(s);
  const history = await afterExitHistory(s, run, ids, taxYearAt(book, run.payDate));
  const elsewhere = await notThroughPayroll(
    s,
    mine.map((r) => ({ personId: r.personId, employmentId: r.employmentId })),
  );
  const orgId = s.actor.orgId;
  for (const row of mine) {
    const former = formers.get(row.personId) ?? null;
    const problems: string[] = [];
    let comp: AfterExitBasis['comp'] = null;
    const notHere = elsewhere.get(row.personId);
    if (notHere)
      problems.push(
        notHere.reason === 'settlement_unpaid' ? 'SETTLEMENT_UNPAID' : 'NOT_THROUGH_PAYROLL',
      );
    else if (members.has(row.personId)) problems.push('EMPLOYED_IN_PERIOD');
    else if (!former || former.employmentId !== row.employmentId)
      problems.push('NOT_FORMER_EMPLOYEE');
    else {
      comp = await compensationOf(
        s,
        { periodFrom: former.exitDate, periodTo: former.exitDate, payDate: run.payDate },
        former.employmentId,
        undefined,
        { salary: false },
      );
      const levies = afterExitLevies(book, run.payDate, comp.scope);
      const any = !levies || levies.pf || levies.esi || levies.pt || levies.lwf;
      for (const p of comp.problems) {
        if (p === 'MISSING_BIRTH_DATE' && levies && !levies.pf) continue;
        if (p === 'NO_CONTRIBUTION_SETTINGS' && !any) continue;
        problems.push(p);
      }
      if (!comp.statutory && any && !problems.includes('NO_CONTRIBUTION_SETTINGS'))
        problems.push('NO_CONTRIBUTION_SETTINGS');
    }
    const statutory = comp?.statutory ?? (comp && problems.length === 0 ? NO_LEVIES : null);
    const panOnRecord = !(complete.get(row.personId)?.missing ?? []).includes('pan');
    out.set(row.personId, {
      former,
      comp,
      statutory,
      panOnRecord,
      problems,
      signature: keyedHash(orgId, {
        afterExit: true,
        comp: comp ? { scope: comp.scope, statutory, problems } : { problems },
        member: former
          ? {
              j: former.joiningDate,
              x: former.exitDate,
              b: former.dateOfBirth,
              e: former.employmentId,
            }
          : null,
        pan: panOnRecord,
        // The rows its year to date reads: another run of this entity locked in the tax year makes
        // this one stale, so it is computed again before it can be locked (review of 7171b89).
        history: history.get(row.personId) ?? [],
      }),
    });
  }
  return out;
}

/** The income-tax year around a date, or null when the pack cannot say (the engine names it). */
function taxYearAt(book: RuleBook, date: string): { start: string; end: string } | null {
  try {
    const r = book.resolve('income_tax', { date, scope: { country: COUNTRY } });
    return { start: r.date('tax_year_start'), end: r.date('tax_year_end') };
  } catch {
    return null;
  }
}

/**
 * For each person paid after exit: the ids of their rows in other locked or paid runs of this legal
 * entity paid in the tax year of this payment, the rows its year to date counts (sorted). Ids only:
 * nothing is decrypted.
 */
async function afterExitHistory(
  s: ScopedSession,
  run: RunRow,
  personIds: readonly string[],
  year: { start: string; end: string } | null,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (personIds.length === 0) return out;
  const rows = await s.tx
    .select({ id: payrollRunPeople.id, personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...personIds]),
        eq(payrollRuns.legalEntityId, run.legalEntityId),
        inArray(payrollRuns.status, ['locked', 'paid']),
        ne(payrollRuns.id, run.id),
        ne(payrollRunPeople.mode, 'release'),
        ne(payrollRunPeople.state, 'excluded'),
        ...(year ? [gte(payrollRuns.payDate, year.start), lte(payrollRuns.payDate, year.end)] : []),
      ),
    )
    .orderBy(asc(payrollRunPeople.id));
  for (const r of rows) out.set(r.personId, [...(out.get(r.personId) ?? []), r.id]);
  return out;
}

/**
 * Holds, until the transaction ends, every person this run pays (in person order, after the run's
 * own lock): two runs paying the same person lock one after the other, so the second sees the first
 * locked in its year to date and is refused as stale. Every person, not only those paid after exit,
 * so the leaving month's own run cannot lock unseen beside a payment after exit (review of 14e48a4).
 */
export async function holdAfterExitPeople(s: ScopedSession, runId: string): Promise<void> {
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.runId, runId),
        ne(payrollRunPeople.state, 'excluded'),
      ),
    )
    .orderBy(asc(payrollRunPeople.personId));
  for (const r of rows)
    await s.tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`payroll.after-exit:${s.actor.orgId}:${r.personId}`}, 0))`,
    );
}

/** One after-exit row's engine input (or the problems that stop it), as the compute stores it. */
async function buildAfterExit(
  s: ScopedSession,
  row: RunPersonRow,
  run: RunRow,
  env: RunEnv,
  basis: AfterExitBasis,
  facts: {
    earlier: EarlierRow[];
    oneOffs: OneOffs | undefined;
    opening: PersonOpening | undefined;
    taxMonths?: TaxMonthFacts | undefined;
  },
): Promise<BuiltRow> {
  const extra: OneOffs = facts.oneOffs ?? {
    earnings: [],
    deductions: [],
    adjustments: [],
    sources: [],
  };
  const sourceSignature = keyedHash(s.actor.orgId, extra.sources);
  const former = basis.former;
  const comp = basis.comp;
  const statutory = basis.statutory;
  // As for anyone else: no tax on part of a year.
  const unaccounted = openingProblem(facts.opening);
  if (basis.problems.length > 0 || !former || !comp || !statutory || unaccounted) {
    const problems = [...basis.problems, ...(unaccounted ? [unaccounted] : [])];
    return {
      row,
      member: former,
      input: null,
      extras: null,
      problems: problems.length > 0 ? problems : ['NOT_FORMER_EMPLOYEE'],
      paySignature: basis.signature,
      sourceSignature,
    };
  }
  const before = facts.opening ? await openingMonthsOf(s, facts.opening) : [];
  const tax = await taxFactsOf(s, env, former, run, {
    ifWithheld: 'default',
    openingRegime: appliedRegime(before),
  });
  if (tax.withheld)
    return {
      row,
      member: former,
      input: null,
      extras: null,
      problems: ['DECLARATION_WITHHELD'],
      paySignature: basis.signature,
      sourceSignature,
    };
  const assembled = assembleInput({
    mode: 'one_off',
    period: { from: run.periodFrom, to: run.periodTo, payDate: run.payDate },
    employeeId: former.employmentId,
    joiningDate: former.joiningDate,
    exitDate: former.exitDate,
    scope: comp.scope,
    salary: [],
    salaryRange: [],
    statutory,
    time: null,
    policy: env.policy.policy,
    tax,
    taxYear: env.taxYear,
    esiPeriodNumber: env.esiPeriodNumber,
    earlier: facts.earlier,
    opening: openingArgs(env, before),
    ...taxMonthArgs(facts.taxMonths),
    oneOffEarnings: extra.earnings,
    deductions: extra.deductions,
    skipMonthlyLevies: env.policy.offCyclePtExempt,
    afterExit: { panOnRecord: basis.panOnRecord },
  });
  const extras: RowExtras = {
    format: 'solarhr.payroll-run-extras/1',
    historyRefs: [],
    reversalsApplied: [],
    unplaced: [],
    sources: extra.sources,
    adjustments: extra.adjustments,
    priced: [],
    time: {
      attendanceFrom: null,
      attendanceTo: null,
      inSnapshot: false,
      daysAfterCutOff: 0,
      overtimeMinutes: 0,
      holidayClaims: 0,
      lateLop: [],
      reversals: [],
    },
    notes: ['after_exit'],
    ...(assembled.notes.openingMonths.length > 0 ? { broughtIn: true } : {}),
  };
  return {
    row,
    member: former,
    input: assembled.input,
    extras,
    problems: [],
    paySignature: basis.signature,
    sourceSignature,
  };
}

/**
 * Contribution settings for a payment after exit when no levy applies to it and none are on record:
 * nothing is worked out, so nothing in them is read (the engine skips every levy).
 */
const NO_LEVIES: StatutorySettings = {
  pf: null,
  esi: { coveredEarlierInPeriod: false, isDisabled: false, withinDisabilityWaiver: false },
  professionalTax: { isWoman: false, exempt: true },
  lwf: { applicable: false },
  minimumWage: null,
};

/** Which levies `after_exit_payments` applies at a date (null when it cannot be read). */
function afterExitLevies(
  book: RuleBook,
  date: string,
  scope: Scope,
): { pf: boolean; esi: boolean; pt: boolean; lwf: boolean } | null {
  try {
    const r = book.resolve(AFTER_EXIT_PACK, { date, scope });
    return {
      pf: r.boolean('pf_applies'),
      esi: r.boolean('esi_applies'),
      pt: r.boolean('professional_tax_applies'),
      lwf: r.boolean('lwf_applies'),
    };
  } catch {
    return null;
  }
}
