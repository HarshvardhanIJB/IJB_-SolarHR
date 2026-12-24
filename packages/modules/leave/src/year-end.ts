import { and, asc, desc, eq, inArray, lte } from '@solarhr/db/orm';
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
  hasPermission,
  submitForApproval,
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

/** Days taken or taken back, less days given back, after a date. */
function usedSince(rows: readonly LedgerRow[], date: string): number {
  return rows
    .filter(
      (r) =>
        r.effectiveOn > date &&
        (r.kind === 'debit' ||
          (r.kind === 'adjustment' && (r.sourceType === 'request_release' || r.milliDays < 0))),
    )
    .reduce((sum, r) => sum - r.milliDays, 0);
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
  // Days spoken for (waiting requests, encashment not yet paid) are not the year end's to move.
  const spoken =
    (await waitingMilli(t, input.personId, input.leaveTypeId, input.year.to)) +
    (await heldEncashmentMilli(t, input.personId, input.leaveTypeId));
  return yearEndAmounts({
    rule: input.rule,
    policyCapMilli: input.capMilli,
    balanceAtEndMilli: sumBalance(atEnd.map((x) => x.line)) - spoken,
    usedSinceMilli: usedSince(
      rows.map((x) => x.row),
      input.year.to,
    ),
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
  if (!hasPermission(s.actor, p['leave.year_end.manage'])) throw new AccessDeniedError();
  const t = trustedSession(s);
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
    return { ...result, runId: open.id };
  }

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
  if (open) {
    await t.tx.delete(leaveYearEndLines).where(eq(leaveYearEndLines.runId, open.id));
  }
  if (lines.length === 0) return { ...result, runId: open?.id ?? null };
  const runId =
    open?.id ??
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
  if (!open) {
    await notifyHr(t, {
      event: leaveEvents.yearEndReady,
      vars: { year: year.to },
      path: '/staff/leave/year-end',
      today,
    });
  }
  return { ...result, runId, lines: lines.length };
}

/** Sends a draft proposal to a second person. Needs `leave.year_end.manage`. */
export async function submitYearEnd(
  s: ScopedSession,
  runId: string,
  options: { now?: Date } = {},
): Promise<void> {
  if (!hasPermission(s.actor, p['leave.year_end.manage'])) throw new AccessDeniedError();
  const run = await s.get(yearEndRunsResource, runId);
  if (run.status !== 'draft') throw new ConflictError('errors.leave.notDraft');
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
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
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
  const approvalOf = new Map(approvals.map((a) => [a.entityId, a.id]));
  return runs.map((run) => ({
    id: run.id,
    yearFrom: run.yearFrom,
    yearTo: run.yearTo,
    status: run.status,
    approvalRequestId: approvalOf.get(run.id) ?? null,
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
): Promise<void> {
  const [run] = await t.tx
    .select()
    .from(leaveYearEndRuns)
    .where(and(eq(leaveYearEndRuns.orgId, t.actor.orgId), eq(leaveYearEndRuns.id, runId)))
    .for('update');
  if (!run) throw new ValidationError('errors.leave.notFound');
  if (run.status !== 'pending') throw new ConflictError('errors.leave.notPending');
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
    if (!type || !rule || !seat) continue;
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
      await t.tx.insert(leaveEncashments).values({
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

/** Declares the year-end approval once, at import. */
export function registerYearEndApproval(): void {
  const close = async (
    t: ScopedSession,
    id: string,
    status: 'rejected' | 'sent_back' | 'withdrawn',
  ) => {
    await t.update(yearEndRunsResource, id, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: YEAR_END_ENTITY,
    subject: 'none',
    noSubjectReason: 'A year-end proposal covers every person with a balance, not one of them.',
    readPermission: p['leave.year_end.read'],
    onApproved: async ({ session, trusted, request }) =>
      applyRun(trusted, request.entityId, session.actor.userId),
    onRejected: async ({ trusted, request }) => close(trusted, request.entityId, 'rejected'),
    onSentBack: async ({ trusted, request }) => close(trusted, request.entityId, 'sent_back'),
    onWithdrawn: async ({ trusted, request }) => close(trusted, request.entityId, 'withdrawn'),
  });
}
