import { and, asc, desc, eq, inArray, lte, notInArray } from '@solarhr/db/orm';
import {
  approvalRequests,
  leaveEncashments,
  leaveLedgerEntries,
  leaveRequests,
  leaveTypeVersions,
  leaveTypes,
  leaveYearEndLines,
  leaveYearEndRuns,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  defineApprovalEntity,
  grantsFor,
  submitForApproval,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT, YEAR_END_ENTITY } from './constants';
import { heldEncashmentMilli, payComponentExists, sealAmount, valueEncashment } from './encashment';
import { leaveEvents } from './events';
import { listLeaveTypes } from './leave-types';
import { ledgerLines, postLedgerEntry, type LedgerRow } from './ledger';
import { notifyHr } from './notify-hr';
import { leavePermissions as p } from './permissions';
import { reopen } from './reopen';
import { orgToday, trustedSession } from './person';
import { policyBook, readLeavePolicy } from './policy';
import { yearEndRunsResource, yearEndLinesResource } from './resources';
import { readLeaveSettings } from './settings';
import {
  previousLeaveYear,
  readTypeRules,
  sumBalance,
  yearEndAmounts,
  type LeaveYear,
  type TypeRules,
  type YearEndAmounts,
} from './pure';

/*
 * Closing a leave year. A job (or HR) proposes, per person and type with a year-end rule, what
 * carries forward, what lapses and what is paid out. Nothing moves until HR submits the proposal and
 * a second person approves it. A person and type already closed for a year are never closed again,
 * so running it twice adds nothing.
 */

/**
 * What changed the old year's balance after it ended: leave of the old year given back, and days of
 * the old year paid out by a later run. Leave of the new year is not counted: it cannot use days the
 * year end moves.
 */
async function changedAfterMilli(
  t: ScopedSession,
  rows: readonly LedgerRow[],
  year: LeaveYear,
): Promise<number> {
  const later = rows.filter((r) => r.effectiveOn > year.to && r.sourceId);
  const released = later.filter(
    (r) => r.kind === 'adjustment' && r.sourceType === 'request_release',
  );
  const paid = later.filter((r) => r.kind === 'debit' && r.sourceType === 'encashment');
  const oldRequests =
    released.length === 0
      ? []
      : await t.tx
          .select({ id: leaveRequests.id })
          .from(leaveRequests)
          .where(
            and(
              eq(leaveRequests.orgId, t.actor.orgId),
              inArray(
                leaveRequests.id,
                released.map((r) => r.sourceId!),
              ),
              lte(leaveRequests.fromDate, year.to),
            ),
          );
  const oldHolds =
    paid.length === 0
      ? []
      : await t.tx
          .select({ id: leaveEncashments.id })
          .from(leaveEncashments)
          .where(
            and(
              eq(leaveEncashments.orgId, t.actor.orgId),
              inArray(
                leaveEncashments.id,
                paid.map((r) => r.sourceId!),
              ),
              lte(leaveEncashments.yearFrom, year.from),
            ),
          );
  const mine = new Set([...oldRequests, ...oldHolds].map((r) => r.id));
  return [...released, ...paid]
    .filter((r) => mine.has(r.sourceId!))
    .reduce((sum, r) => sum + r.milliDays, 0);
}

/** Days of the old year still waiting for a decision: they are neither carried nor lapsed yet. */
async function waitingMilli(
  t: ScopedSession,
  personId: string,
  leaveTypeId: string,
  yearTo: string,
): Promise<number> {
  const rows = await t.tx
    .select({ milli: leaveRequests.milliDays })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, personId),
        eq(leaveRequests.leaveTypeId, leaveTypeId),
        eq(leaveRequests.status, 'pending'),
        lte(leaveRequests.fromDate, yearTo),
      ),
    );
  return rows.reduce((sum, r) => sum + r.milli, 0);
}

async function amountsFor(
  t: ScopedSession,
  input: {
    personId: string;
    leaveTypeId: string;
    rule: NonNullable<TypeRules['yearEnd']>;
    capMilli: number;
    year: LeaveYear;
  },
): Promise<YearEndAmounts | null> {
  const rows = await ledgerLines(t, input.personId, input.leaveTypeId);
  const atEnd = rows.filter((x) => x.row.effectiveOn <= input.year.to);
  if (atEnd.length === 0) return null;
  // Days of the old year spoken for (waiting requests, encashment asked then and not yet paid) are
  // not the year end's to move. Days asked for in the new year are the new year's.
  const spoken =
    (await waitingMilli(t, input.personId, input.leaveTypeId, input.year.to)) +
    (await heldEncashmentMilli(t, input.personId, input.leaveTypeId, undefined, input.year.from));
  const old =
    sumBalance(atEnd.map((x) => x.line)) +
    (await changedAfterMilli(
      t,
      rows.map((x) => x.row),
      input.year,
    )) -
    spoken;
  // Never more than the whole balance still holds, so a close can never take it below nothing.
  const all =
    sumBalance(rows.map((x) => x.line)) -
    (await heldEncashmentMilli(t, input.personId, input.leaveTypeId));
  return yearEndAmounts({
    rule: input.rule,
    policyCapMilli: input.capMilli,
    balanceAtEndMilli: Math.min(old, all),
  });
}

/** Whether an approved proposal has closed the year for this person and type. */
async function isClosed(
  t: ScopedSession,
  personId: string,
  leaveTypeId: string,
  yearFrom: string,
): Promise<boolean> {
  const [row] = await t.tx
    .select({ id: leaveYearEndLines.id })
    .from(leaveYearEndLines)
    .innerJoin(leaveYearEndRuns, eq(leaveYearEndRuns.id, leaveYearEndLines.runId))
    .where(
      and(
        eq(leaveYearEndLines.orgId, t.actor.orgId),
        eq(leaveYearEndLines.personId, personId),
        eq(leaveYearEndLines.leaveTypeId, leaveTypeId),
        eq(leaveYearEndLines.posted, true),
        eq(leaveYearEndRuns.yearFrom, yearFrom),
        eq(leaveYearEndRuns.status, 'approved'),
      ),
    );
  return !!row;
}

/** The year-end rule of a type as it stood on a date. */
async function yearEndRuleOn(
  t: ScopedSession,
  leaveTypeId: string,
  date: string,
): Promise<NonNullable<TypeRules['yearEnd']> | undefined> {
  const [version] = await t.tx
    .select({ rules: leaveTypeVersions.rules, to: leaveTypeVersions.effectiveTo })
    .from(leaveTypeVersions)
    .where(
      and(
        eq(leaveTypeVersions.orgId, t.actor.orgId),
        eq(leaveTypeVersions.leaveTypeId, leaveTypeId),
        lte(leaveTypeVersions.effectiveFrom, date),
      ),
    )
    .orderBy(desc(leaveTypeVersions.effectiveFrom))
    .limit(1);
  if (!version || (version.to !== null && version.to < date)) return undefined;
  return readTypeRules(version.rules).yearEnd;
}

/**
 * What the year end before `from` will still take from the balance: a request for the new year is
 * not offered days that are about to lapse or be paid out, whether or not anyone has approved yet.
 * The rule read is the one the proposal for that year will read.
 */
export async function unclosedYearEndMilli(
  t: ScopedSession,
  input: { personId: string; leaveTypeId: string; capMilli: number; from: string },
): Promise<number> {
  const settings = await readLeaveSettings(t);
  const year = previousLeaveYear(input.from, settings.yearStarts);
  const rule = await yearEndRuleOn(t, input.leaveTypeId, year.to);
  if (!rule) return 0;
  if (await isClosed(t, input.personId, input.leaveTypeId, year.from)) return 0;
  const amounts = await amountsFor(t, {
    personId: input.personId,
    leaveTypeId: input.leaveTypeId,
    rule,
    capMilli: input.capMilli,
    year,
  });
  return amounts ? amounts.lapseMilli + amounts.encashMilli : 0;
}

export interface YearEndProposal {
  runId: string | null;
  yearFrom: string;
  yearTo: string;
  lines: number;
}

/**
 * Proposes the close of the last leave year. An open draft is rebuilt; a proposal waiting for
 * approval is left alone. Needs `leave.year_end.manage` (the nightly job runs as the system).
 */
export async function proposeYearEnd(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<YearEndProposal> {
  requireOrgWide(s, p['leave.year_end.manage']);
  const t = trustedSession(s);
  const mine = await peopleOf(t, [s.actor.userId]);
  const today = await orgToday(s, options.now ?? clockNow());
  const settings = await readLeaveSettings(t);
  const year = previousLeaveYear(today, settings.yearStarts);
  const result: YearEndProposal = { runId: null, yearFrom: year.from, yearTo: year.to, lines: 0 };

  const [open] = await t.tx
    .select()
    .from(leaveYearEndRuns)
    .where(
      and(
        eq(leaveYearEndRuns.orgId, s.actor.orgId),
        eq(leaveYearEndRuns.yearFrom, year.from),
        inArray(leaveYearEndRuns.status, ['draft', 'pending', 'sent_back']),
      ),
    );
  if (open && open.status !== 'draft') {
    if (open.status !== 'sent_back') return { ...result, runId: open.id };
    // Preparing again replaces one that was sent back to whoever prepares. One resubmitted is
    // waiting for its decision, and one sent by somebody else is theirs to resubmit or withdraw.
    if (!(await withdrawSentBack(s, open.id))) return { ...result, runId: open.id };
  }
  const draft = open?.status === 'draft' ? open : undefined;

  const types = (await listLeaveTypes(t, { asOf: year.to })).filter(
    (x) => readTypeRules(x.version?.rules).yearEnd,
  );
  if (types.length === 0) return result;
  const holders = await t.tx
    .selectDistinct({
      personId: leaveLedgerEntries.personId,
      typeId: leaveLedgerEntries.leaveTypeId,
    })
    .from(leaveLedgerEntries)
    .where(
      and(
        eq(leaveLedgerEntries.orgId, s.actor.orgId),
        lte(leaveLedgerEntries.effectiveOn, year.to),
        inArray(
          leaveLedgerEntries.leaveTypeId,
          types.map((x) => x.id),
        ),
      ),
    );
  if (holders.length === 0) return result;
  const book = await policyBook(t);
  const directory = await loadDirectory(
    t,
    [...new Set(holders.map((h) => h.personId))],
    year.to,
    year.to,
  );
  const lines: (typeof leaveYearEndLines.$inferInsert)[] = [];
  for (const holder of holders) {
    const type = types.find((x) => x.id === holder.typeId)!;
    if (mine.has(holder.personId)) continue;
    if (await isClosed(t, holder.personId, holder.typeId, year.from)) continue;
    const seat = directory.seatOf(holder.personId, year.to);
    // A person who has left is settled, not carried forward.
    if (!seat) continue;
    // Leave of the old year still waiting is decided first; the next proposal takes this one.
    if ((await waitingMilli(t, holder.personId, holder.typeId, year.to)) > 0) continue;
    const policy = readLeavePolicy(book, {
      gradeCode: seat.gradeCode,
      typeCode: type.code,
      date: year.to,
    });
    const amounts = await amountsFor(t, {
      personId: holder.personId,
      leaveTypeId: holder.typeId,
      rule: readTypeRules(type.version!.rules).yearEnd!,
      capMilli: policy?.capMilli ?? 0,
      year,
    });
    if (!amounts || amounts.closingMilli <= 0) continue;
    lines.push({
      orgId: s.actor.orgId,
      runId: '',
      personId: holder.personId,
      leaveTypeId: holder.typeId,
      ...amounts,
      legalEntityId: seat.legalEntityId,
      departmentId: seat.departmentId,
      createdBy: s.actor.userId,
    });
  }
  if (draft) {
    await t.tx.delete(leaveYearEndLines).where(eq(leaveYearEndLines.runId, draft.id));
  }
  if (lines.length === 0) return { ...result, runId: draft?.id ?? null };
  const runId =
    draft?.id ??
    (
      await t.tx
        .insert(leaveYearEndRuns)
        .values({
          orgId: s.actor.orgId,
          yearFrom: year.from,
          yearTo: year.to,
          status: 'draft',
          createdBy: s.actor.userId,
        })
        .returning({ id: leaveYearEndRuns.id })
    )[0]!.id;
  await t.tx.insert(leaveYearEndLines).values(lines.map((line) => ({ ...line, runId })));
  await s.audit({
    action: 'leave.year_end.propose',
    entityType: AUDIT.yearEnd,
    entityId: runId,
    metadata: { yearFrom: year.from, lines: lines.length },
  });
  if (!draft) {
    await notifyHr(t, {
      event: leaveEvents.yearEndReady,
      vars: { year: year.to },
      path: '/staff/leave/year-end',
      today,
    });
  }
  return { ...result, runId, lines: lines.length };
}

/** Which of these people are the logins named: nobody decides a line about themself. */
async function peopleOf(
  t: ScopedSession,
  userIds: readonly (string | null)[],
): Promise<Set<string>> {
  const ids = userIds.filter((x): x is string => !!x);
  if (ids.length === 0) return new Set();
  const rows = await t.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, t.actor.orgId), inArray(people.userId, ids)));
  return new Set(rows.map((r) => r.id));
}

/**
 * A year end is proposed for the whole company, so it takes the right over the whole company: a
 * narrower one would send on lines its holder cannot see.
 */
function requireOrgWide(s: ScopedSession, permission: string): void {
  if (!grantsFor(s.actor, permission).some((g) => g.scopeType === 'all')) {
    throw new AccessDeniedError();
  }
}

/** Sends a draft proposal to a second person. Needs `leave.year_end.manage`. */
export async function submitYearEnd(
  s: ScopedSession,
  runId: string,
  options: { now?: Date } = {},
): Promise<void> {
  requireOrgWide(s, p['leave.year_end.manage']);
  const run = await s.get(yearEndRunsResource, runId);
  if (run.status !== 'draft') throw new ConflictError('errors.leave.notDraft');
  // The sender's own lines stay in the proposal for everybody to see, but this run does not change
  // them (`applyRun`). A proposal holding nothing else cannot be sent by them at all.
  const t = trustedSession(s);
  const mine = await peopleOf(t, [s.actor.userId]);
  const [left] = await t.tx
    .select({ id: leaveYearEndLines.id })
    .from(leaveYearEndLines)
    .where(
      and(
        eq(leaveYearEndLines.runId, runId),
        mine.size > 0 ? notInArray(leaveYearEndLines.personId, [...mine]) : undefined,
      ),
    )
    .limit(1);
  if (!left) throw new ConflictError('errors.leave.onlyOwnLines');
  await s.update(yearEndRunsResource, runId, { status: 'pending' });
  await submitForApproval(
    s,
    {
      entityType: YEAR_END_ENTITY,
      entityId: runId,
      makerId: s.actor.userId!,
      title: `Leave year end, ${run.yearTo}`,
      facts: {},
    },
    { now: options.now ?? clockNow() },
  );
}

export interface YearEndLineView {
  id: string;
  personId: string;
  personName: string;
  typeName: string;
  closingMilli: number;
  carryMilli: number;
  lapseMilli: number;
  encashMilli: number;
  posted: boolean;
}

export interface YearEndRunView {
  id: string;
  yearFrom: string;
  yearTo: string;
  status: string;
  approvalRequestId: string | null;
  lines: YearEndLineView[];
}

/** The proposals, newest first, with their lines. Needs `leave.year_end.read`. */
export async function listYearEnds(s: ScopedSession): Promise<YearEndRunView[]> {
  const runs = await s.list(yearEndRunsResource, {
    orderBy: [desc(leaveYearEndRuns.yearFrom), desc(leaveYearEndRuns.createdAt)],
    limit: 20,
  });
  if (runs.length === 0) return [];
  const t = trustedSession(s);
  const lines = await s.list(yearEndLinesResource, {
    where: inArray(
      leaveYearEndLines.runId,
      runs.map((r) => r.id),
    ),
    limit: 5000,
  });
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(eq(people.orgId, s.actor.orgId));
  const types = await t.tx
    .select({ id: leaveTypes.id, name: leaveTypes.name })
    .from(leaveTypes)
    .where(eq(leaveTypes.orgId, s.actor.orgId));
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const typeOf = new Map(types.map((n) => [n.id, n.name]));
  const approvals = await t.tx
    .select({
      id: approvalRequests.id,
      entityId: approvalRequests.entityId,
      status: approvalRequests.status,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, YEAR_END_ENTITY),
        inArray(
          approvalRequests.entityId,
          runs.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a]));
  return runs.map((run) => ({
    id: run.id,
    yearFrom: run.yearFrom,
    yearTo: run.yearTo,
    // Resubmitted, it waits again, though the run itself is only told at the decision.
    status:
      run.status === 'sent_back' && approvalOf.get(run.id)?.status === 'pending'
        ? 'pending'
        : run.status,
    approvalRequestId: approvalOf.get(run.id)?.id ?? null,
    lines: lines
      .filter((l) => l.runId === run.id)
      .map((l) => ({
        id: l.id,
        personId: l.personId,
        personName: nameOf.get(l.personId) ?? '',
        typeName: typeOf.get(l.leaveTypeId) ?? '',
        closingMilli: l.closingMilli,
        carryMilli: l.carryMilli,
        lapseMilli: l.lapseMilli,
        encashMilli: l.encashMilli,
        posted: l.posted,
      }))
      .sort(
        (a, b) => a.personName.localeCompare(b.personName) || a.typeName.localeCompare(b.typeName),
      ),
  }));
}

async function applyRun(
  t: ScopedSession,
  runId: string,
  actorUserId: string | null,
  /** Whoever prepared, sent and approves: their own lines are not posted by this run. */
  involved: readonly (string | null)[],
): Promise<void> {
  const [run] = await t.tx
    .select()
    .from(leaveYearEndRuns)
    .where(and(eq(leaveYearEndRuns.orgId, t.actor.orgId), eq(leaveYearEndRuns.id, runId)))
    .for('update');
  if (!run) throw new ValidationError('errors.leave.notFound');
  const now = await reopen(run, () => t.update(yearEndRunsResource, run.id, { status: 'pending' }));
  if (now.status !== 'pending') throw new ConflictError('errors.leave.notPending');
  const own = await peopleOf(t, [...involved, run.createdBy]);
  const today = await orgToday(t);
  const year = { from: run.yearFrom, to: run.yearTo };
  // What lapses does so on the last day of the year.
  const effectiveOn = run.yearTo;
  const lines = await t.tx
    .select()
    .from(leaveYearEndLines)
    .where(eq(leaveYearEndLines.runId, run.id));
  const types = await listLeaveTypes(t, { asOf: run.yearTo, includeInactive: true });
  const book = await policyBook(t);
  const directory = await loadDirectory(
    t,
    [...new Set(lines.map((l) => l.personId))],
    run.yearTo,
    run.yearTo,
  );
  let posted = 0;
  for (const line of lines) {
    const type = types.find((x) => x.id === line.leaveTypeId);
    const rule = readTypeRules(type?.version?.rules).yearEnd;
    const seat = directory.seatOf(line.personId, run.yearTo);
    if (!type || !rule || !seat || own.has(line.personId)) continue;
    const policy = readLeavePolicy(book, {
      gradeCode: seat.gradeCode,
      typeCode: type.code,
      date: run.yearTo,
    });
    const now = await amountsFor(t, {
      personId: line.personId,
      leaveTypeId: line.leaveTypeId,
      rule,
      capMilli: policy?.capMilli ?? 0,
      year,
    });
    // The approver approved these figures. A line that no longer matches in any of them, or whose
    // person has leave of the old year still waiting, is left for the next proposal.
    if (
      !now ||
      now.closingMilli !== line.closingMilli ||
      now.carryMilli !== line.carryMilli ||
      now.lapseMilli !== line.lapseMilli ||
      now.encashMilli !== line.encashMilli ||
      (await waitingMilli(t, line.personId, line.leaveTypeId, run.yearTo)) > 0
    ) {
      continue;
    }
    const component = readTypeRules(type.version!.rules).payComponent;
    let value: Awaited<ReturnType<typeof valueEncashment>> | null = null;
    if (line.encashMilli > 0) {
      if (!component || !(await payComponentExists(t, component))) continue;
      value = await valueEncashment(t, {
        personId: line.personId,
        milliDays: line.encashMilli,
        date: run.yearTo,
      });
      if ('problem' in value) continue;
    }
    if (line.lapseMilli > 0) {
      await postLedgerEntry(t, {
        personId: line.personId,
        leaveTypeId: line.leaveTypeId,
        kind: 'expiry',
        milliDays: -line.lapseMilli,
        effectiveOn,
        sourceType: 'year_end',
        sourceId: run.id,
        idempotencyKey: `year_end:${run.yearFrom}:${line.personId}:${line.leaveTypeId}:lapse`,
        explanation: [
          {
            code: 'year_end.lapsed',
            params: { yearTo: run.yearTo, milliDays: line.lapseMilli },
            versionIds: [],
          },
        ],
        legalEntityId: line.legalEntityId,
        departmentId: line.departmentId,
        createdBy: actorUserId,
      });
    }
    // The days to be paid are held; they leave the balance with the pay run that pays them.
    if (value && !('problem' in value)) {
      const [made] = await t.tx
        .insert(leaveEncashments)
        .values({
          orgId: t.actor.orgId,
          personId: line.personId,
          leaveTypeId: line.leaveTypeId,
          milliDays: line.encashMilli,
          amountEnc: await sealAmount(t, value.amount),
          componentKey: component!,
          ruleVersionIds: value.versionIds,
          source: 'year_end',
          yearFrom: run.yearFrom,
          status: 'approved',
          decidedAt: new Date(),
          legalEntityId: line.legalEntityId,
          departmentId: line.departmentId,
          createdBy: actorUserId,
        })
        .returning({ id: leaveEncashments.id });
      await t.audit({
        action: 'leave.encashment.create',
        entityType: AUDIT.encashment,
        entityId: made!.id,
        after: { personId: line.personId, milliDays: line.encashMilli, source: 'year_end' },
      });
    }
    await t.tx
      .update(leaveYearEndLines)
      .set({ posted: true })
      .where(eq(leaveYearEndLines.id, line.id));
    posted += 1;
  }
  await t.update(yearEndRunsResource, run.id, { status: 'approved', decidedAt: new Date() });
  await t.audit({
    action: 'leave.year_end.approve',
    entityType: AUDIT.yearEnd,
    entityId: run.id,
    after: { posted, kept: lines.length - posted, on: today },
  });
}

/** Withdraws a proposal sent back to this person, so that a new one can be prepared. */
async function withdrawSentBack(s: ScopedSession, runId: string): Promise<boolean> {
  const t = trustedSession(s);
  const [approval] = await t.tx
    .select({
      id: approvalRequests.id,
      status: approvalRequests.status,
      makerId: approvalRequests.makerId,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, YEAR_END_ENTITY),
        eq(approvalRequests.entityId, runId),
      ),
    );
  if (approval?.status !== 'sent_back' || approval.makerId !== s.actor.userId) return false;
  await withdrawRequest(s, approval.id, {
    comment: 'Replaced by a new year-end proposal.',
  });
  return true;
}

/** Declares the year-end approval once, at import. */
export function registerYearEndApproval(): void {
  const close = async (
    t: ScopedSession,
    id: string,
    status: 'rejected' | 'sent_back' | 'withdrawn',
  ) => {
    if (status !== 'withdrawn') {
      const [run] = await t.tx.select().from(leaveYearEndRuns).where(eq(leaveYearEndRuns.id, id));
      if (run) await reopen(run, () => t.update(yearEndRunsResource, id, { status: 'pending' }));
    }
    await t.update(yearEndRunsResource, id, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: YEAR_END_ENTITY,
    subject: 'none',
    noSubjectReason: 'A year-end proposal covers every person with a balance, not one of them.',
    readPermission: p['leave.year_end.read'],
    onApproved: async ({ session, trusted, request }) =>
      applyRun(trusted, request.entityId, session.actor.userId, [
        session.actor.userId,
        request.makerId,
        request.submittedBy,
      ]),
    onRejected: async ({ trusted, request }) => close(trusted, request.entityId, 'rejected'),
    onSentBack: async ({ trusted, request }) => close(trusted, request.entityId, 'sent_back'),
    onWithdrawn: async ({ trusted, request }) => close(trusted, request.entityId, 'withdrawn'),
  });
}
