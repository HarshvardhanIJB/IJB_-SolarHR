import { and, asc, desc, eq, gte, inArray, ne, sql } from '@solarhr/db/orm';
import {
  legalEntities,
  payrollPayGroups,
  payrollRunEvents,
  payrollRunPeople,
  payrollRuns,
  payrollVarianceReviews,
  payrollAdjustments,
  payrollAdjustmentTypes,
} from '@solarhr/db';
import {
  assertEntityOpenOn,
  ConflictError,
  NotFoundError,
  ValidationError,
  getFieldCipher,
  type ScopedSession,
} from '@solarhr/core';
import { fromJson } from '@solarhr/payroll';
import { AUDIT, SEAL } from './constants';
import { can, namesOf, require_, today, userNames } from './context';
import {
  writeRunEvent as event,
  currentFingerprint,
  syncRunPeople,
  trustedInsert,
} from './compute';
import {
  attendancePeriodOf,
  lastPayGroups,
  loadFormerMembers,
  loadMembers,
  loadRun,
  type Member,
  type RunRow,
} from './gather';
import { settingsOn } from './groups';
import { guardRelease, lockRunRow } from './release-check';
import { notThroughPayroll } from './former-checks';
import { payrollRunPermissions as p } from './permissions';
import { leaveOutChoices, monthPaidBy } from './supplementary';
import { runPeopleResource, runsResource } from './resources';
import {
  addMonths,
  isDate,
  isPayMonth,
  monthOf,
  payDateFor,
  payDateRuleOf,
  payPeriodOf,
  staleFindings,
  stageOf,
  type Fingerprint,
  type RunKind,
  type RunStatus,
  totalsView,
  type RunTotals,
  type RunTotalsView,
  type StaleFinding,
} from './pure';

/*
 * Runs: opening one, listing them, and the decisions a preparer makes about people (leave one out
 * with a reason). A regular run is one pay month of a pay group and needs the group's earlier regular
 * runs to be locked, because carry-forwards and year-to-date figures come from locked results. A
 * supplementary run is for a month already locked; an off-cycle run is one-off payments for chosen
 * people.
 */

export type { RunRow };

export interface CreateRunInput {
  payGroupId: string;
  kind: 'regular' | 'supplementary' | 'off_cycle';
  /** `YYYY-MM`: the pay month (regular and supplementary). */
  month?: string;
  /** Off-cycle: the pay date. Supplementary: the pay date (default today). */
  payDate?: string;
  label?: string;
  /** Off-cycle: the people paid. */
  personIds?: string[];
}

export async function createRun(
  s: ScopedSession,
  input: CreateRunInput,
  options: { now?: Date } = {},
): Promise<RunRow> {
  require_(s, p['payroll.run.prepare']);
  const [group] = await s.tx
    .select()
    .from(payrollPayGroups)
    .where(
      and(eq(payrollPayGroups.orgId, s.actor.orgId), eq(payrollPayGroups.id, input.payGroupId)),
    );
  if (!group) throw new NotFoundError();
  if (!group.active) throw new ConflictError('errors.payrollRun.groupInactive');
  const label = input.label?.trim() || null;
  if (label && label.length > 80) throw new ValidationError('errors.payrollRun.badLabel');
  const todayDate = await today(s, options.now);

  let periodFrom: string;
  let periodTo: string;
  let payDate: string;
  if (input.kind === 'off_cycle') {
    if (!input.payDate || !isDate(input.payDate))
      throw new ValidationError('errors.payrollRun.badDate');
    if (!input.personIds?.length) throw new ValidationError('errors.payrollRun.chooseSomeone');
    periodFrom = periodTo = payDate = input.payDate;
    if (!label) throw new ValidationError('errors.payrollRun.labelRequired');
  } else {
    if (!input.month || !isPayMonth(input.month))
      throw new ValidationError('errors.payrollRun.badMonth');
    const period = payPeriodOf(input.month);
    periodFrom = period.from;
    periodTo = period.to;
    const version = await settingsOn(s, group.id, periodTo);
    if (!version) throw new ConflictError('errors.payrollRun.noSettings');
    payDate =
      input.kind === 'supplementary' && input.payDate
        ? input.payDate
        : payDateFor(payDateRuleOf(version), period);
    if (!isDate(payDate)) throw new ValidationError('errors.payrollRun.badDate');
    if (input.kind === 'supplementary' && !label)
      throw new ValidationError('errors.payrollRun.labelRequired');
  }

  // A run for a period that starts after its entity's last day is refused.
  await assertEntityOpenOn(
    s.tx,
    s.actor.orgId,
    group.legalEntityId,
    periodFrom,
    'errors.payrollRun.entityClosedForPeriod',
  );

  if (input.kind === 'regular') {
    const [clash] = await s.tx
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.orgId, s.actor.orgId),
          eq(payrollRuns.payGroupId, group.id),
          eq(payrollRuns.kind, 'regular'),
          eq(payrollRuns.periodFrom, periodFrom),
          ne(payrollRuns.status, 'cancelled'),
        ),
      );
    if (clash) throw new ConflictError('errors.payrollRun.runExists');
    const [open] = await s.tx
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.orgId, s.actor.orgId),
          eq(payrollRuns.payGroupId, group.id),
          eq(payrollRuns.kind, 'regular'),
          sql`${payrollRuns.periodFrom} < ${periodFrom}`,
          inArray(payrollRuns.status, ['draft', 'verifying', 'approving', 'approved']),
        ),
      );
    if (open) throw new ConflictError('errors.payrollRun.earlierRunOpen');
    const attendance = await attendancePeriodOf(s, {
      legalEntityId: group.legalEntityId,
      payGroupId: group.id,
      periodFrom,
      periodTo,
    });
    if (!attendance) throw new ConflictError('errors.payrollRun.noAttendanceCycle');
  }
  if (input.kind === 'supplementary') {
    const [base] = await s.tx
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.orgId, s.actor.orgId),
          eq(payrollRuns.payGroupId, group.id),
          eq(payrollRuns.kind, 'regular'),
          eq(payrollRuns.periodFrom, periodFrom),
          inArray(payrollRuns.status, ['locked', 'paid']),
        ),
      );
    if (!base) throw new ConflictError('errors.payrollRun.monthNotLocked');
  }
  const attendance =
    input.kind === 'off_cycle'
      ? null
      : await attendancePeriodOf(s, {
          legalEntityId: group.legalEntityId,
          payGroupId: group.id,
          periodFrom,
          periodTo,
        });
  const run = await s.create(runsResource, {
    payGroupId: group.id,
    legalEntityId: group.legalEntityId,
    kind: input.kind,
    label,
    periodFrom,
    periodTo,
    payDate,
    status: 'draft',
    attendancePeriodId: attendance?.id ?? null,
  });
  await event(s, run.id, 'created', { to: 'draft' });
  if (input.kind === 'off_cycle') {
    const members = await loadMembers(s, run);
    const chosen = members.filter((m) => input.personIds!.includes(m.personId));
    if (chosen.length !== new Set(input.personIds).size)
      throw new ValidationError('errors.payrollRun.personNotMember');
    await trustedInsert(s, run, chosen, 'one_off');
  } else {
    await syncRunPeople(s, run);
  }
  void todayDate;
  return run;
}

/** A one-off that cannot be added, naming whom it is about; the words say what to do instead. */
export class OneOffRefusedError extends ConflictError {
  constructor(
    code: string,
    readonly refusedNames: readonly string[],
  ) {
    super(code);
  }
}

/** Why each of these people cannot be added for one-off payments: the first reason that applies. */
async function assertCanAddOneOff(
  s: ScopedSession,
  run: RunRow,
  members: readonly Member[],
  personIds: readonly string[],
): Promise<void> {
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId, state: payrollRunPeople.state })
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  const stateOf = new Map(rows.map((r) => [r.personId, r.state]));
  const paid = await monthPaidBy(s, run, personIds);
  const member = new Set(members.map((m) => m.personId));
  const refused = [
    ['oneOffLeftOut', (id: string) => stateOf.get(id) === 'excluded' && !paid.has(id)],
    ['oneOffPaidElsewhere', (id: string) => stateOf.get(id) === 'excluded'],
    ['oneOffAlreadyIn', (id: string) => stateOf.has(id)],
    ['oneOffNotMember', (id: string) => !member.has(id)],
  ] as const;
  for (const [code, applies] of refused) {
    const ids = personIds.filter(applies);
    if (ids.length === 0) continue;
    const names = await namesOf(s, ids);
    throw new OneOffRefusedError(
      `errors.payrollRun.${code}`,
      ids.map((id) => names.get(id) ?? 'someone'),
    );
  }
}

/** Adds people of the pay group who were not in a supplementary run, for one-off payments only. */
export async function addOneOffPeople(
  s: ScopedSession,
  input: { runId: string; personIds: string[] },
): Promise<number> {
  require_(s, p['payroll.run.prepare']);
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState === 'running' || run.computeState === 'queued')
    throw new ConflictError('errors.payrollRun.computing');
  if (run.kind !== 'supplementary') throw new ConflictError('errors.payrollRun.notSupplementary');
  const members = await loadMembers(s, run);
  await assertCanAddOneOff(s, run, members, [...new Set(input.personIds)]);
  const chosen = members.filter((m) => input.personIds.includes(m.personId));
  await guardRelease(() => trustedInsert(s, run, chosen, 'one_off'));
  return chosen.length;
}

/**
 * WP-39: former employees a draft supplementary run can pay after exit: their employment in the
 * run's legal entity ended before its period, no employment in the entity overlaps the period, and
 * the run's pay group is the one that last paid them (`lastPayGroups`). People already in the run,
 * and people whose dues are not paid through payroll after they left (`notThroughPayroll`), are left
 * out. Needs `payroll.run.prepare` on this run's legal entity (as adding does); names and dates only.
 */
export async function formerEmployeeOptions(
  s: ScopedSession,
  input: { runId: string },
): Promise<
  {
    personId: string;
    personName: string;
    employeeCode: string | null;
    exitDate: string;
  }[]
> {
  require_(s, p['payroll.run.prepare']);
  const run = await s.get(runsResource, input.runId);
  // Preparing in general is not enough: names, codes and exit dates are only for whoever may
  // prepare this run (review of 7171b89).
  if (!(await s.allows(runsResource, p['payroll.run.prepare'], run))) throw new NotFoundError();
  if (run.kind !== 'supplementary' || run.status !== 'draft') return [];
  const formers = await loadFormerMembers(s, run);
  const have = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  const haveIds = new Set(have.map((h) => h.personId));
  const listed = [...formers.values()].filter((f) => !haveIds.has(f.personId));
  const elsewhere = await notThroughPayroll(s, listed);
  const candidates = listed.filter((f) => !elsewhere.has(f.personId));
  const groups = await lastPayGroups(s, {
    legalEntityId: run.legalEntityId,
    personIds: candidates.map((c) => c.personId),
  });
  return candidates
    .filter((c) => groups.get(c.personId) === run.payGroupId)
    .sort((a, b) => (a.exitDate > b.exitDate ? -1 : a.exitDate < b.exitDate ? 1 : 0))
    .slice(0, 200)
    .map((c) => ({
      personId: c.personId,
      personName: c.personName,
      employeeCode: c.employeeCode,
      exitDate: c.exitDate,
    }));
}

/**
 * WP-39: adds former employees to a draft supplementary run, to be paid what fell due after they
 * left (one-off items only, in the engine's after-exit mode). Each must be a former employee of the
 * run's legal entity for its period (`notFormerEmployee`), last paid by the run's pay group
 * (`formerOtherGroup`), not already in the run (`alreadyInRun`), someone whose dues are paid
 * through payroll after they left (`formerNotPayable`: not the dues of someone who has died, said
 * without the reason), and with no approved final settlement still unpaid
 * (`formerSettlementUnpaid`: a run of the month they left pays it, with its levies). A recovery still owed by the person is not netted here. Audited per person
 * (no amounts).
 */
export async function addFormerEmployees(
  s: ScopedSession,
  input: { runId: string; personIds: string[] },
): Promise<number> {
  require_(s, p['payroll.run.prepare']);
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState === 'running' || run.computeState === 'queued')
    throw new ConflictError('errors.payrollRun.computing');
  if (run.kind !== 'supplementary') throw new ConflictError('errors.payrollRun.notSupplementary');
  const ids = [...new Set(input.personIds)];
  if (ids.length === 0) throw new ValidationError('errors.payrollRun.chooseSomeone');
  await s.allows(runsResource, p['payroll.run.prepare'], run).then((ok) => {
    if (!ok) throw new NotFoundError();
  });
  const have = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  const haveIds = new Set(have.map((h) => h.personId));
  if (ids.some((id) => haveIds.has(id))) throw new ConflictError('errors.payrollRun.alreadyInRun');
  const formers = await loadFormerMembers(s, run, ids);
  if (ids.some((id) => !formers.has(id)))
    throw new ConflictError('errors.payrollRun.notFormerEmployee');
  const groups = await lastPayGroups(s, { legalEntityId: run.legalEntityId, personIds: ids });
  if (ids.some((id) => groups.get(id) !== run.payGroupId))
    throw new ConflictError('errors.payrollRun.formerOtherGroup');
  const chosen = ids.map((id) => formers.get(id)!);
  const elsewhere = await notThroughPayroll(s, chosen);
  if ([...elsewhere.values()].some((f) => f.reason === 'not_through_payroll'))
    throw new ConflictError('errors.payrollRun.formerNotPayable');
  if (elsewhere.size > 0) throw new ConflictError('errors.payrollRun.formerSettlementUnpaid');
  const inserted = await guardRelease(() =>
    s.tx
      .insert(payrollRunPeople)
      .values(
        chosen.map((m) => ({
          orgId: s.actor.orgId,
          runId: run.id,
          personId: m.personId,
          employmentId: m.employmentId,
          legalEntityId: run.legalEntityId,
          state: 'included' as const,
          mode: 'one_off' as const,
          afterExit: true,
        })),
      )
      .returning({ id: payrollRunPeople.id, personId: payrollRunPeople.personId }),
  );
  for (const row of inserted)
    await s.audit({
      action: 'payroll.run.former_added',
      entityType: AUDIT.person,
      entityId: row.id,
      after: { runId: run.id, personId: row.personId, afterExit: true },
    });
  return inserted.length;
}

/**
 * For other modules (WP-39, additive): for former employees of a legal entity in a period, the pay
 * group whose supplementary run of that period would pay them after exit: the group that last paid
 * them, when it is active and has settings for the period's last day (as `createRun` requires);
 * otherwise null (no such run can be made). People who are not former employees there are absent.
 * The caller has already checked its own permission; reads only.
 */
export async function afterExitPayGroups(
  s: ScopedSession,
  input: {
    legalEntityId: string;
    periodFrom: string;
    periodTo: string;
    personIds: readonly string[];
  },
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (input.personIds.length === 0) return out;
  const formers = await loadFormerMembers(s, input, input.personIds);
  const last = await lastPayGroups(s, {
    legalEntityId: input.legalEntityId,
    personIds: [...formers.keys()],
  });
  const usable = new Map<string, boolean>();
  for (const personId of formers.keys()) {
    const groupId = last.get(personId) ?? null;
    if (groupId === null) {
      out.set(personId, null);
      continue;
    }
    if (!usable.has(groupId)) {
      const [group] = await s.tx
        .select({ active: payrollPayGroups.active })
        .from(payrollPayGroups)
        .where(and(eq(payrollPayGroups.orgId, s.actor.orgId), eq(payrollPayGroups.id, groupId)));
      usable.set(groupId, !!group?.active && !!(await settingsOn(s, groupId, input.periodTo)));
    }
    out.set(personId, usable.get(groupId) ? groupId : null);
  }
  return out;
}

/** Leaves a person out of a draft run (they are not calculated or paid in it), with a reason. */
export async function excludePerson(
  s: ScopedSession,
  input: { runId: string; personId: string; reason: string },
): Promise<void> {
  require_(s, p['payroll.run.prepare']);
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState === 'running' || run.computeState === 'queued')
    throw new ConflictError('errors.payrollRun.computing');
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.payrollRun.reasonRequired');
  const [row] = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.personId, input.personId)));
  if (!row) throw new NotFoundError();
  if (row.state !== 'included') throw new ConflictError('errors.payrollRun.personNotIncluded');
  // A row that releases held pay (a release row, or a person's own row the release was added to)
  // is not left out: the lock would mark the hold released while nothing pays it (WP-37 review 7).
  if (row.mode === 'release' || row.releasesRowId !== null)
    throw new ConflictError('errors.payrollRun.releaseNotExcluded');
  const [open] = await s.tx
    .execute<{ n: number }>(
      sql`select count(*)::int as n from payroll_holds where run_id = ${run.id}::uuid and person_id = ${input.personId}::uuid and status in ('pending', 'approved')`,
    )
    .then((r) => r.rows);
  if ((open?.n ?? 0) > 0) throw new ConflictError('errors.payrollRun.holdOpen');
  await guardRelease(() =>
    s.tx
      .update(payrollRunPeople)
      .set({ state: 'excluded', reason })
      .where(eq(payrollRunPeople.id, row.id)),
  );
  await s.audit({
    action: 'payroll.run.person_excluded',
    entityType: AUDIT.person,
    entityId: row.id,
    after: { runId: run.id, personId: input.personId },
  });
}

/** Puts an excluded person back into a draft run. */
export async function includePerson(
  s: ScopedSession,
  input: { runId: string; personId: string },
): Promise<void> {
  require_(s, p['payroll.run.prepare']);
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  if (run.computeState === 'running' || run.computeState === 'queued')
    throw new ConflictError('errors.payrollRun.computing');
  const [row] = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.personId, input.personId)));
  if (!row || row.state !== 'excluded') throw new NotFoundError();
  await s.tx
    .update(payrollRunPeople)
    .set({ state: 'included', reason: null })
    .where(eq(payrollRunPeople.id, row.id));
  await s.audit({
    action: 'payroll.run.person_included',
    entityType: AUDIT.person,
    entityId: row.id,
    after: { runId: run.id, personId: input.personId },
  });
}

/**
 * Cancels a draft run that was opened by mistake (it keeps its history). The holds it had chosen to
 * release are given back first, in the same transaction and before the status change: a held row is
 * released by one run at most (`payroll_rp_release_once_uq`), so a cancelled run must not keep it.
 * Each give-back is audited on the hold, naming the cancelled run. A compute still waiting for the
 * worker is called off, so a run can be cancelled while the worker is down.
 */
export async function cancelRun(s: ScopedSession, input: { runId: string }): Promise<void> {
  require_(s, p['payroll.run.prepare']);
  const run = await lockRunRow(s, input.runId);
  if (run.status !== 'draft') throw new ConflictError('errors.payrollRun.notDraft');
  // Not while a compute runs. One that only waits is called off with the run: the sweep claims a
  // queued draft in one conditional update on this row, so it either claimed it before this lock
  // (refused here) or finds it no longer queued.
  if (run.computeState === 'running') throw new ConflictError('errors.payrollRun.computing');
  // The holds this run chose to release (each held row's approved hold), given back before the run
  // is cancelled.
  const chosen = await s.tx.execute<{ row_id: string; hold_id: string | null }>(
    sql`select p.id as row_id, h.id as hold_id
          from payroll_run_people p
          join payroll_run_people held on held.id = p.releases_row_id
          left join payroll_holds h
            on h.run_id = held.run_id and h.person_id = held.person_id and h.status = 'approved'
         where p.org_id = ${s.actor.orgId}::uuid and p.run_id = ${run.id}::uuid
         order by p.id
           for update of p`,
  );
  if (chosen.rows.length > 0) {
    await s.tx
      .update(payrollRunPeople)
      .set({ releasesRowId: null })
      .where(
        inArray(
          payrollRunPeople.id,
          chosen.rows.map((c) => c.row_id),
        ),
      );
    for (const c of chosen.rows)
      await s.audit({
        action: 'payroll.hold.release_given_back',
        entityType: c.hold_id ? AUDIT.hold : AUDIT.person,
        entityId: c.hold_id ?? c.row_id,
        before: { inRunId: run.id },
        after: { reason: 'run_cancelled' },
      });
  }
  const queued = run.computeState === 'queued';
  await s.tx
    .update(payrollRuns)
    .set({ status: 'cancelled', ...(queued ? { computeState: 'idle', computeTotal: 0 } : {}) })
    .where(eq(payrollRuns.id, run.id));
  await event(s, run.id, 'cancelled', { from: 'draft', to: 'cancelled' });
  await s.audit({
    action: 'payroll.run.cancelled',
    entityType: AUDIT.run,
    entityId: run.id,
    before: { status: 'draft', ...(queued ? { computeState: 'queued' } : {}) },
    after: { status: 'cancelled' },
  });
}

export interface RunView {
  id: string;
  payGroupId: string;
  groupCode: string;
  groupName: string;
  legalEntityId: string;
  entityName: string;
  kind: RunKind;
  label: string | null;
  periodFrom: string;
  periodTo: string;
  payDate: string;
  status: RunStatus;
  stage: ReturnType<typeof stageOf>;
  people: number;
  excluded: number;
  held: number;
  compute: {
    state: RunRow['computeState'];
    done: number;
    total: number;
    error: string | null;
    at: string | null;
  };
  attendancePeriodId: string | null;
  sentBack: string | null;
  actors: {
    preparedBy: string | null;
    verifiedBy: string | null;
    approvedBy: string | null;
    lockedBy: string | null;
    paidBy: string | null;
  };
  /** The logins behind `actors`, so a screen can say "you did this stage". */
  actorIds: {
    preparedBy: string | null;
    verifiedBy: string | null;
    approvedBy: string | null;
    lockedBy: string | null;
  };
  paid: { on: string; reference: string } | null;
  lockedAt: string | null;
  /** Totals; null unless the reader holds `payroll.result.read` and the run has been computed. */
  totals: RunTotalsView | null;
}

async function toViews(s: ScopedSession, runs: RunRow[]): Promise<RunView[]> {
  if (runs.length === 0) return [];
  const groups = await s.tx
    .select({ id: payrollPayGroups.id, code: payrollPayGroups.code, name: payrollPayGroups.name })
    .from(payrollPayGroups)
    .where(eq(payrollPayGroups.orgId, s.actor.orgId));
  const group = new Map(groups.map((g) => [g.id, g]));
  const entities = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId));
  const entity = new Map(entities.map((e) => [e.id, e.name]));
  const counts = await s.tx
    .select({
      runId: payrollRunPeople.runId,
      state: payrollRunPeople.state,
      mode: payrollRunPeople.mode,
      n: sql<number>`count(*)::int`,
    })
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(
          payrollRunPeople.runId,
          runs.map((r) => r.id),
        ),
      ),
    )
    .groupBy(payrollRunPeople.runId, payrollRunPeople.state, payrollRunPeople.mode);
  const names = await userNames(
    s,
    runs.flatMap((r) => [r.sentBy, r.verifiedBy, r.approvedBy, r.lockedBy, r.paidBy]),
  );
  const seeAmounts = can(s, p['payroll.result.read']);
  const cipher = getFieldCipher();
  const out: RunView[] = [];
  for (const run of runs) {
    const mine = counts.filter((c) => c.runId === run.id);
    const sum = (f: (c: (typeof mine)[number]) => boolean) =>
      mine.filter(f).reduce((a, c) => a + c.n, 0);
    let totals: RunTotalsView | null = null;
    if (seeAmounts && run.totalsEnc) {
      const stored = fromJson<{ totals: RunTotals }>(
        await cipher.decrypt(run.totalsEnc, { orgId: s.actor.orgId, purpose: SEAL.totals }),
      );
      totals = totalsView(stored.totals);
    }
    const g = group.get(run.payGroupId);
    out.push({
      id: run.id,
      payGroupId: run.payGroupId,
      groupCode: g?.code ?? '',
      groupName: g?.name ?? '',
      legalEntityId: run.legalEntityId,
      entityName: entity.get(run.legalEntityId) ?? '',
      kind: run.kind as RunKind,
      label: run.label,
      periodFrom: run.periodFrom,
      periodTo: run.periodTo,
      payDate: run.payDate,
      status: run.status as RunStatus,
      stage: stageOf(run.status as RunStatus),
      people: sum((c) => c.state !== 'excluded' && c.mode !== 'release'),
      excluded: sum((c) => c.state === 'excluded'),
      held: sum((c) => c.state === 'held'),
      compute: {
        state: run.computeState as RunRow['computeState'],
        done: run.computeDone,
        total: run.computeTotal,
        error: run.computeError,
        at: run.computedAt?.toISOString() ?? null,
      },
      attendancePeriodId: run.attendancePeriodId,
      sentBack: run.sentBackComment,
      actors: {
        preparedBy: run.sentBy ? (names.get(run.sentBy) ?? '') : null,
        verifiedBy: run.verifiedBy ? (names.get(run.verifiedBy) ?? '') : null,
        approvedBy: run.approvedBy ? (names.get(run.approvedBy) ?? '') : null,
        lockedBy: run.lockedBy ? (names.get(run.lockedBy) ?? '') : null,
        paidBy: run.paidBy ? (names.get(run.paidBy) ?? '') : null,
      },
      actorIds: {
        preparedBy: run.sentBy,
        verifiedBy: run.verifiedBy,
        approvedBy: run.approvedBy,
        lockedBy: run.lockedBy,
      },
      paid: run.paidOn ? { on: run.paidOn, reference: run.bankReference ?? '' } : null,
      lockedAt: run.lockedAt?.toISOString() ?? null,
      totals,
    });
  }
  return out;
}

/** The runs the actor may see, newest period first. Needs `payroll.run.read`. */
export async function listRuns(
  s: ScopedSession,
  input: { payGroupId?: string | undefined; includeCancelled?: boolean | undefined } = {},
): Promise<RunView[]> {
  require_(s, p['payroll.run.read']);
  const rows = await s.list(runsResource, {
    where: and(
      input.payGroupId ? eq(payrollRuns.payGroupId, input.payGroupId) : undefined,
      input.includeCancelled ? undefined : ne(payrollRuns.status, 'cancelled'),
    ),
    orderBy: [desc(payrollRuns.periodFrom), desc(payrollRuns.createdAt)],
    limit: 200,
  });
  return toViews(s, rows);
}

export interface UnpaidPerson {
  id: string;
  name: string;
  /** What one-offs have paid them for the month, by name: they are not the month's pay. */
  oneOffs: string[];
}

export interface UnpaidMonth {
  /** First day of the pay month. */
  periodFrom: string;
  /** The latest run that left them out, or the regular run they were never in. */
  runId: string;
  groupName: string;
  /** To be paid by a supplementary run of the month. */
  people: UnpaidPerson[];
  /** Left out by an approved choice on their absence case: not payroll's to pay as things stand. */
  absent: UnpaidPerson[];
}

/**
 * Who a locked run has not paid a month, and no run since: left out of it, or employed in the month
 * and in no locked run of it (recorded after the run was made). The checks of a run go once it is
 * locked, so this is where a month still owed stays in sight. The last twelve months, newest first.
 * Needs `payroll.run.read`; no figure is returned.
 */
export async function monthsStillUnpaid(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<UnpaidMonth[]> {
  require_(s, p['payroll.run.read']);
  const since = `${addMonths(monthOf(await today(s, options.now)), -12)}-01`;
  const runs = await s.list(runsResource, {
    where: and(
      inArray(payrollRuns.status, ['locked', 'paid']),
      ne(payrollRuns.kind, 'off_cycle'),
      gte(payrollRuns.periodFrom, since),
    ),
    orderBy: [desc(payrollRuns.periodFrom), desc(payrollRuns.lockedAt)],
    limit: 500,
  });
  if (runs.length === 0) return [];
  const rows = await s.tx
    .select({
      runId: payrollRunPeople.runId,
      personId: payrollRunPeople.personId,
      state: payrollRunPeople.state,
      mode: payrollRunPeople.mode,
    })
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(
          payrollRunPeople.runId,
          runs.map((r) => r.id),
        ),
      ),
    );
  const byRun = new Map(runs.map((r) => [r.id, r]));
  const monthKey = (run: RunRow, personId: string) =>
    `${run.legalEntityId}:${run.periodFrom}:${personId}`;
  const keyed = rows.map((r) => ({ ...r, key: monthKey(byRun.get(r.runId)!, r.personId) }));
  const paid = new Set(
    keyed.filter((r) => r.mode === 'full' && r.state !== 'excluded').map((r) => r.key),
  );
  const seen = new Set<string>();
  const owed: { run: RunRow; personIds: string[] }[] = [];
  const add = (run: RunRow, personIds: readonly string[]) => {
    const fresh = personIds.filter((id) => {
      const key = monthKey(run, id);
      if (paid.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    const entry = owed.find((o) => o.run.id === run.id);
    if (entry) entry.personIds.push(...fresh);
    else owed.push({ run, personIds: fresh });
  };
  for (const run of runs)
    add(
      run,
      keyed
        .filter((r) => r.runId === run.id && r.mode === 'full' && r.state === 'excluded')
        .map((r) => r.personId),
    );
  // Someone recorded after a regular run was made, whom no run of the month has at all.
  const inSomeRun = new Set(keyed.filter((r) => r.mode === 'full').map((r) => r.key));
  for (const run of runs.filter((r) => r.kind === 'regular')) {
    const members = await loadMembers(s, run);
    add(
      run,
      members.map((m) => m.personId).filter((id) => !inSomeRun.has(monthKey(run, id))),
    );
  }
  if (owed.length === 0) return [];
  const ids = [...new Set(owed.flatMap((o) => o.personIds))];
  const views = new Map(
    (
      await toViews(
        s,
        owed.map((o) => o.run),
      )
    ).map((v) => [v.id, v]),
  );
  const names = await namesOf(s, ids);
  const oneOffs = await oneOffsPaid(
    s,
    keyed.filter((r) => r.mode === 'one_off' && r.state !== 'excluded' && ids.includes(r.personId)),
  );
  const absences = new Set<string>();
  for (const periodFrom of new Set(owed.map((o) => o.run.periodFrom)))
    for (const c of await leaveOutChoices(s, periodFrom, ids))
      absences.add(`${periodFrom}:${c.personId}`);
  return owed
    .sort((a, b) => (a.run.periodFrom < b.run.periodFrom ? 1 : -1))
    .map((o) => {
      const person = (id: string): UnpaidPerson => ({
        id,
        name: names.get(id) ?? '',
        oneOffs: oneOffs.get(monthKey(o.run, id)) ?? [],
      });
      const sorted = o.personIds.map(person).sort((a, b) => a.name.localeCompare(b.name));
      const away = (x: UnpaidPerson) => absences.has(`${o.run.periodFrom}:${x.id}`);
      return {
        periodFrom: o.run.periodFrom,
        runId: o.run.id,
        groupName: views.get(o.run.id)?.groupName ?? '',
        people: sorted.filter((x) => !away(x)),
        absent: sorted.filter(away),
      };
    });
}

/** What the one-off rows of locked runs paid, by month and person: the names of the entries. */
async function oneOffsPaid(
  s: ScopedSession,
  rows: readonly { runId: string; personId: string; key: string }[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (rows.length === 0) return out;
  const entered = await s.tx
    .select({
      runId: payrollAdjustments.runId,
      personId: payrollAdjustments.personId,
      label: payrollAdjustmentTypes.label,
    })
    .from(payrollAdjustments)
    .innerJoin(payrollAdjustmentTypes, eq(payrollAdjustmentTypes.id, payrollAdjustments.typeId))
    .where(
      and(
        eq(payrollAdjustments.orgId, s.actor.orgId),
        eq(payrollAdjustments.status, 'approved'),
        inArray(
          payrollAdjustments.runId,
          rows.map((r) => r.runId),
        ),
      ),
    );
  for (const row of rows) {
    const labels = entered
      .filter((e) => e.runId === row.runId && e.personId === row.personId)
      .map((e) => e.label);
    // A one-off made of another module's items (a claim, an incentive) has no entry of its own.
    out.set(row.key, [
      ...new Set([...(out.get(row.key) ?? []), ...(labels.length ? labels : ['other items'])]),
    ]);
  }
  return out;
}

export interface RunDetail extends RunView {
  /** Why the stored results no longer match the facts (draft runs only). */
  stale: { reason: StaleFinding['reason']; people: { id: string; name: string }[] }[];
  attendance: { id: string; from: string; to: string; status: string; version: number } | null;
  events: {
    action: string;
    from: string | null;
    to: string | null;
    by: string;
    at: string;
    comment: string | null;
  }[];
  reviewed: string[];
}

/** One run with its stage history. Needs `payroll.run.read`. */
export async function getRun(s: ScopedSession, input: { runId: string }): Promise<RunDetail> {
  require_(s, p['payroll.run.read']);
  const run = await s.get(runsResource, input.runId);
  const [view] = await toViews(s, [run]);
  let stale: RunDetail['stale'] = [];
  if (run.status === 'draft' && run.computeState === 'done') {
    const findings = staleFindings(
      run.fingerprint as unknown as Fingerprint,
      await currentFingerprint(s, run),
    );
    const names = await namesOf(
      s,
      findings.flatMap((f) => f.personIds),
    );
    stale = findings.map((f) => ({
      reason: f.reason,
      people: f.personIds.map((id) => ({ id, name: names.get(id) ?? '' })),
    }));
  }
  const attendance = run.attendancePeriodId
    ? ((
        await s.tx.execute<{
          id: string;
          from: string;
          to: string;
          status: string;
          version: number;
        }>(
          sql`select id, from_date::text as "from", to_date::text as "to", status, current_version as version
                from period_close_periods where org_id = ${s.actor.orgId}::uuid and id = ${run.attendancePeriodId}::uuid`,
        )
      ).rows[0] ?? null)
    : null;
  const ev = await s.tx
    .select()
    .from(payrollRunEvents)
    .where(and(eq(payrollRunEvents.orgId, s.actor.orgId), eq(payrollRunEvents.runId, run.id)))
    .orderBy(asc(payrollRunEvents.at));
  const who = await userNames(
    s,
    ev.map((e) => e.actorId),
  );
  const reviews = await s.tx
    .select({ personId: payrollVarianceReviews.personId })
    .from(payrollVarianceReviews)
    .where(
      and(
        eq(payrollVarianceReviews.orgId, s.actor.orgId),
        eq(payrollVarianceReviews.runId, run.id),
      ),
    );
  return {
    ...view!,
    stale,
    attendance,
    events: ev.map((e) => ({
      action: e.action,
      from: e.fromStatus,
      to: e.toStatus,
      by: who.get(e.actorId ?? '') ?? '',
      at: e.at.toISOString(),
      comment: e.comment,
    })),
    reviewed: reviews.map((r) => r.personId),
  };
}

export { loadRun, runPeopleResource };

/** The people a pay group pays on a date (to choose who an off-cycle run pays). Needs `payroll.run.prepare`. */
export async function payGroupMembers(
  s: ScopedSession,
  input: { payGroupId: string; asOf?: string | undefined },
  options: { now?: Date } = {},
): Promise<{ personId: string; personName: string; employeeCode: string | null }[]> {
  require_(s, p['payroll.run.prepare']);
  const [group] = await s.tx
    .select()
    .from(payrollPayGroups)
    .where(
      and(eq(payrollPayGroups.orgId, s.actor.orgId), eq(payrollPayGroups.id, input.payGroupId)),
    );
  if (!group) throw new NotFoundError();
  await s
    .allows(runsResource, p['payroll.run.prepare'], {
      orgId: s.actor.orgId,
      legalEntityId: group.legalEntityId,
    })
    .then((ok) => {
      if (!ok) throw new NotFoundError();
    });
  const asOf = input.asOf && isDate(input.asOf) ? input.asOf : await today(s, options.now);
  const members = await loadMembers(s, {
    legalEntityId: group.legalEntityId,
    payGroupId: group.id,
    periodFrom: asOf,
    periodTo: asOf,
  });
  return members.map((m) => ({
    personId: m.personId,
    personName: m.personName,
    employeeCode: m.employeeCode,
  }));
}

/**
 * For other modules (additive, WP-37 reviews 5 and 6): the pay groups of a legal entity whose runs
 * for a period would include each of these people: groups a run can be created for (active, with a
 * settings version for the period's last day, as `createRun` requires) and the same membership rule
 * a run uses. The caller has already checked its own permission; reads only.
 */
export async function payGroupsOfPeople(
  s: ScopedSession,
  input: {
    legalEntityId: string;
    periodFrom: string;
    periodTo: string;
    personIds: readonly string[];
    /** Only the groups that take this job of the person (someone may hold another in the month). */
    employmentId?: string | undefined;
  },
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (input.personIds.length === 0) return out;
  const wanted = new Set(input.personIds);
  const groups = await s.tx
    .select({ id: payrollPayGroups.id })
    .from(payrollPayGroups)
    .where(
      and(
        eq(payrollPayGroups.orgId, s.actor.orgId),
        eq(payrollPayGroups.legalEntityId, input.legalEntityId),
        eq(payrollPayGroups.active, true),
      ),
    )
    // By code, so that where two groups take someone the first is the same one every time.
    .orderBy(payrollPayGroups.code);
  for (const group of groups) {
    if (!(await settingsOn(s, group.id, input.periodTo))) continue;
    const members = await loadMembers(s, {
      legalEntityId: input.legalEntityId,
      payGroupId: group.id,
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
    });
    for (const m of members) {
      if (!wanted.has(m.personId)) continue;
      if (input.employmentId && m.employmentId !== input.employmentId) continue;
      const taken = out.get(m.personId) ?? [];
      if (!taken.includes(group.id)) out.set(m.personId, [...taken, group.id]);
    }
  }
  return out;
}

/** The runs (not cancelled) that read an attendance period, for the link from a closed period to its run. Needs `payroll.run.read`. */
export async function runsForPeriod(
  s: ScopedSession,
  input: { periodId: string },
): Promise<
  {
    id: string;
    kind: RunKind;
    label: string | null;
    groupName: string;
    periodFrom: string;
    status: RunStatus;
  }[]
> {
  require_(s, p['payroll.run.read']);
  const rows = await s.list(runsResource, {
    where: and(
      eq(payrollRuns.attendancePeriodId, input.periodId),
      ne(payrollRuns.status, 'cancelled'),
    ),
    orderBy: [desc(payrollRuns.periodFrom), desc(payrollRuns.createdAt)],
    limit: 20,
  });
  if (rows.length === 0) return [];
  const groups = await s.tx
    .select({ id: payrollPayGroups.id, name: payrollPayGroups.name })
    .from(payrollPayGroups)
    .where(eq(payrollPayGroups.orgId, s.actor.orgId));
  const name = new Map(groups.map((g) => [g.id, g.name]));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as RunKind,
    label: r.label,
    groupName: name.get(r.payGroupId) ?? '',
    periodFrom: r.periodFrom,
    status: r.status as RunStatus,
  }));
}
