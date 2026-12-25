import { and, asc, desc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  approvalRequests,
  leaveAdjustments,
  leaveCancellations,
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
  hasPermission,
  submitForApproval,
  withdrawRequest,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT, WAITING_STATUSES, YEAR_END_ENTITY } from './constants';
import { heldEncashmentMilli, payComponentExists, sealAmount, valueEncashment } from './encashment';
import { leaveEvents } from './events';
import { listLeaveTypes } from './leave-types';
import { ledgerLines, postLedgerEntry, type LedgerRow } from './ledger';
import { notifyHr } from './notify-hr';
import { leavePermissions as p } from './permissions';
import { reopen } from './reopen';
import { orgToday, trustedSession, visiblePeopleIds } from './person';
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
 * What changed the old year's closing position after its last day: leave of the old year given
 * back, days of the old year paid out by a later run, and corrections that name the old year. Leave
 * of the new year is never counted: it comes out of what carries and what is newly earned.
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
  const corrected = later.filter((r) => r.sourceType === 'adjustment');
  const ids = (list: readonly LedgerRow[]) => list.map((r) => r.sourceId!);
  const mine = new Set<string>();
  if (released.length > 0) {
    const found = await t.tx
      .select({ id: leaveRequests.id })
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.orgId, t.actor.orgId),
          inArray(leaveRequests.id, ids(released)),
          lte(leaveRequests.fromDate, year.to),
        ),
      );
    for (const x of found) mine.add(x.id);
  }
  if (paid.length > 0) {
    const found = await t.tx
      .select({ id: leaveEncashments.id })
      .from(leaveEncashments)
      .where(
        and(
          eq(leaveEncashments.orgId, t.actor.orgId),
          inArray(leaveEncashments.id, ids(paid)),
          lte(leaveEncashments.yearFrom, year.from),
        ),
      );
    for (const x of found) mine.add(x.id);
  }
  if (corrected.length > 0) {
    const found = await t.tx
      .select({ id: leaveAdjustments.id })
      .from(leaveAdjustments)
      .where(
        and(
          eq(leaveAdjustments.orgId, t.actor.orgId),
          inArray(leaveAdjustments.id, ids(corrected)),
          lte(leaveAdjustments.leaveYearFrom, year.from),
        ),
      );
    for (const x of found) mine.add(x.id);
  }
  return [...released, ...paid, ...corrected]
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
        inArray(leaveRequests.status, [...WAITING_STATUSES]),
        lte(leaveRequests.fromDate, yearTo),
      ),
    );
  return rows.reduce((sum, r) => sum + r.milli, 0);
}

/** What of the old year still waits for its decision. */
export type Undecided = 'leave' | 'payment' | 'earlyEnd';

interface UndecidedBalance {
  personId: string;
  leaveTypeId: string;
  reason: Undecided;
}

/**
 * The balances with something of the old year still to be decided: leave asked then, days asked then
 * to be paid, or a request to end leave of that year early. Each may move days of the old year
 * whichever way it goes, so none of these balances is closed until it is decided. Nothing escapes the
 * year-end rule by being refused, or agreed, after the close.
 */
async function undecidedBalances(
  t: ScopedSession,
  year: LeaveYear,
  only?: { personId: string; leaveTypeId: string },
): Promise<UndecidedBalance[]> {
  const leave = await t.tx
    .select({ personId: leaveRequests.personId, leaveTypeId: leaveRequests.leaveTypeId })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        only ? eq(leaveRequests.personId, only.personId) : undefined,
        only ? eq(leaveRequests.leaveTypeId, only.leaveTypeId) : undefined,
        inArray(leaveRequests.status, [...WAITING_STATUSES]),
        lte(leaveRequests.fromDate, year.to),
      ),
    );
  const payment = await t.tx
    .select({ personId: leaveEncashments.personId, leaveTypeId: leaveEncashments.leaveTypeId })
    .from(leaveEncashments)
    .where(
      and(
        eq(leaveEncashments.orgId, t.actor.orgId),
        only ? eq(leaveEncashments.personId, only.personId) : undefined,
        only ? eq(leaveEncashments.leaveTypeId, only.leaveTypeId) : undefined,
        inArray(leaveEncashments.status, [...WAITING_STATUSES]),
        lte(leaveEncashments.yearFrom, year.from),
      ),
    );
  const earlyEnd = await t.tx
    .select({ personId: leaveRequests.personId, leaveTypeId: leaveRequests.leaveTypeId })
    .from(leaveCancellations)
    .innerJoin(leaveRequests, eq(leaveRequests.id, leaveCancellations.requestId))
    .where(
      and(
        eq(leaveCancellations.orgId, t.actor.orgId),
        only ? eq(leaveRequests.personId, only.personId) : undefined,
        only ? eq(leaveRequests.leaveTypeId, only.leaveTypeId) : undefined,
        inArray(leaveCancellations.status, [...WAITING_STATUSES]),
        lte(leaveRequests.fromDate, year.to),
      ),
    );
  return [
    ...leave.map((x) => ({ ...x, reason: 'leave' as const })),
    ...payment.map((x) => ({ ...x, reason: 'payment' as const })),
    ...earlyEnd.map((x) => ({ ...x, reason: 'earlyEnd' as const })),
  ];
}

async function isUndecided(
  t: ScopedSession,
  personId: string,
  leaveTypeId: string,
  year: LeaveYear,
): Promise<boolean> {
  return (await undecidedBalances(t, year, { personId, leaveTypeId })).length > 0;
}

async function amountsFor(
  t: ScopedSession,
  input: {
    personId: string;
    leaveTypeId: string;
    rule: NonNullable<TypeRules['yearEnd']>;
    capMilli: number;
    year: LeaveYear;
    oldYearMilli?: number;
  },
): Promise<YearEndAmounts | null> {
  const rows = await ledgerLines(t, input.personId, input.leaveTypeId);
  const atEnd = rows.filter((x) => x.row.effectiveOn <= input.year.to);
  if (atEnd.length === 0) return null;
  // The old year's closing position, as it stood on its last day. What is spoken for (requests
  // still waiting, days asked then to be paid and not yet paid) is not the year end's to move.
  // Nothing done in the new year changes it: that leave comes out of what carries and is earned.
  const spoken =
    (await waitingMilli(t, input.personId, input.leaveTypeId, input.year.to)) +
    (await heldEncashmentMilli(t, input.personId, input.leaveTypeId, undefined, input.year.from));
  const closing =
    sumBalance(atEnd.map((x) => x.line)) +
    (await changedAfterMilli(
      t,
      rows.map((x) => x.row),
      input.year,
    )) +
    (input.oldYearMilli ?? 0) -
    spoken;
  return yearEndAmounts({
    rule: input.rule,
    policyCapMilli: input.capMilli,
    balanceAtEndMilli: closing,
  });
}

/**
 * Whether this year or a later one has been closed. A close counts whatever an earlier year left
 * behind, so an older run approved afterwards must post nothing again.
 */
async function isClosedSince(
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
        gte(leaveYearEndRuns.yearFrom, yearFrom),
        eq(leaveYearEndRuns.status, 'approved'),
      ),
    );
  return !!row;
}

/** Whether an approved proposal has closed the year for this person and type. */
export async function isYearClosed(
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
 * What the year end before `from` will still take from the balance, or null where none is to come.
 * `oldYearMilli` is a correction of that year not yet made, counted as the close would count it.
 */
export async function takenByOpenYearEnd(
  t: ScopedSession,
  input: {
    personId: string;
    leaveTypeId: string;
    capMilli: number;
    from: string;
    oldYearMilli?: number;
  },
): Promise<number | null> {
  const settings = await readLeaveSettings(t);
  const year = previousLeaveYear(input.from, settings.yearStarts);
  const rule = await yearEndRuleOn(t, input.leaveTypeId, year.to);
  if (!rule) return null;
  if (await isYearClosed(t, input.personId, input.leaveTypeId, year.from)) return null;
  const amounts = await amountsFor(t, {
    personId: input.personId,
    leaveTypeId: input.leaveTypeId,
    rule,
    capMilli: input.capMilli,
    year,
    oldYearMilli: input.oldYearMilli ?? 0,
  });
  return amounts ? amounts.lapseMilli + amounts.encashMilli : 0;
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
  return (await takenByOpenYearEnd(t, input)) ?? 0;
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
    if (await isYearClosed(t, holder.personId, holder.typeId, year.from)) continue;
    const seat = directory.seatOf(holder.personId, year.to);
    // A person who has left is settled, not carried forward.
    if (!seat) continue;
    // What of the old year is still waiting is decided first; a later proposal takes this one.
    if (await isUndecided(t, holder.personId, holder.typeId, year)) continue;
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

/** The person record of a login: nobody approves a line about themself. */
async function personOfUser(t: ScopedSession, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await t.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, t.actor.orgId), eq(people.userId, userId)));
  return row?.id ?? null;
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

/**
 * Sends a draft proposal to a second person. The figures are the product's arithmetic, so a sender
 * may send a run holding their own balance; nobody approves their own (`applyRun`). Needs
 * `leave.year_end.manage`.
 */
export async function submitYearEnd(
  s: ScopedSession,
  runId: string,
  options: { now?: Date } = {},
): Promise<void> {
  requireOrgWide(s, p['leave.year_end.manage']);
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

export interface YearEndWaiting {
  personId: string;
  personName: string;
  typeName: string;
  reason: Undecided | 'sentBack';
  /** The request, for one sent back: its days stay held until it is sent again or withdrawn. */
  request: { id: string; fromDate: string; toDate: string } | null;
}

/**
 * The balances the last year's close leaves alone for now and what each waits for, and every request
 * that was sent back, whatever its year. Needs `leave.year_end.read`; only people the reader may see.
 */
export async function listYearEndWaiting(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<YearEndWaiting[]> {
  if (!hasPermission(s.actor, p['leave.year_end.read'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const year = previousLeaveYear(today, (await readLeaveSettings(t)).yearStarts);
  const all = await listLeaveTypes(t, { asOf: year.to, includeInactive: true });
  const typeName = new Map(all.map((x) => [x.id, x.name]));
  const closes = new Set(
    all.filter((x) => readTypeRules(x.version?.rules).yearEnd).map((x) => x.id),
  );
  const sentBack = await t.tx
    .select({
      id: leaveRequests.id,
      personId: leaveRequests.personId,
      leaveTypeId: leaveRequests.leaveTypeId,
      fromDate: leaveRequests.fromDate,
      toDate: leaveRequests.toDate,
    })
    .from(leaveRequests)
    .where(and(eq(leaveRequests.orgId, s.actor.orgId), eq(leaveRequests.status, 'sent_back')))
    .orderBy(asc(leaveRequests.fromDate));
  // A sent-back request of last year is listed once, as sent back.
  const held = (await undecidedBalances(t, year)).filter(
    (x) =>
      closes.has(x.leaveTypeId) &&
      !(
        x.reason === 'leave' &&
        sentBack.some(
          (r) =>
            r.personId === x.personId && r.leaveTypeId === x.leaveTypeId && r.fromDate <= year.to,
        )
      ),
  );
  if (held.length === 0 && sentBack.length === 0) return [];
  const seen = await visiblePeopleIds(
    s,
    [...new Set([...held, ...sentBack].map((x) => x.personId))],
    p['leave.year_end.read'],
  );
  if (seen.length === 0) return [];
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, seen)));
  const nameOf = new Map(names.map((x) => [x.id, x.name]));
  const out = new Map<string, YearEndWaiting>();
  for (const item of held) {
    const personName = nameOf.get(item.personId);
    if (personName === undefined) continue;
    if (await isYearClosed(t, item.personId, item.leaveTypeId, year.from)) continue;
    out.set(`${item.personId}|${item.leaveTypeId}|${item.reason}`, {
      personId: item.personId,
      personName,
      typeName: typeName.get(item.leaveTypeId) ?? '',
      reason: item.reason,
      request: null,
    });
  }
  for (const item of sentBack) {
    const personName = nameOf.get(item.personId);
    if (personName === undefined) continue;
    out.set(item.id, {
      personId: item.personId,
      personName,
      typeName: typeName.get(item.leaveTypeId) ?? '',
      reason: 'sentBack',
      request: { id: item.id, fromDate: item.fromDate, toDate: item.toDate },
    });
  }
  return [...out.values()].sort(
    (a, b) => a.personName.localeCompare(b.personName) || a.typeName.localeCompare(b.typeName),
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
  /** The approver: their own lines are not posted here, but sent on to another approver. */
  actorUserId: string | null,
): Promise<void> {
  const [run] = await t.tx
    .select()
    .from(leaveYearEndRuns)
    .where(and(eq(leaveYearEndRuns.orgId, t.actor.orgId), eq(leaveYearEndRuns.id, runId)))
    .for('update');
  if (!run) throw new ValidationError('errors.leave.notFound');
  const now = await reopen(run, () => t.update(yearEndRunsResource, run.id, { status: 'pending' }));
  if (now.status !== 'pending') throw new ConflictError('errors.leave.notPending');
  const own = await personOfUser(t, actorUserId);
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
    if (!type || !rule || !seat || line.personId === own) continue;
    if (await isClosedSince(t, line.personId, line.leaveTypeId, run.yearFrom)) continue;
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
    // person has something of the old year still waiting, is left for the next proposal.
    if (
      !now ||
      now.closingMilli !== line.closingMilli ||
      now.carryMilli !== line.carryMilli ||
      now.lapseMilli !== line.lapseMilli ||
      now.encashMilli !== line.encashMilli ||
      (await isUndecided(t, line.personId, line.leaveTypeId, year))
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
  const theirs = lines.filter((line) => line.personId === own);
  if (theirs.length > 0) await passOn(t, run, theirs, actorUserId!);
}

/**
 * The approver's own lines, sent on in their name as a proposal of their own, which another holder
 * of the right approves. So two people are enough to close a year, and one alone is not.
 */
async function passOn(
  t: ScopedSession,
  from: { id: string; yearFrom: string; yearTo: string },
  lines: readonly (typeof leaveYearEndLines.$inferSelect)[],
  senderUserId: string,
): Promise<void> {
  const [next] = await t.tx
    .insert(leaveYearEndRuns)
    .values({
      orgId: t.actor.orgId,
      yearFrom: from.yearFrom,
      yearTo: from.yearTo,
      status: 'draft',
      createdBy: senderUserId,
    })
    .returning({ id: leaveYearEndRuns.id });
  await t.tx.insert(leaveYearEndLines).values(
    lines.map((line) => ({
      orgId: line.orgId,
      runId: next!.id,
      personId: line.personId,
      leaveTypeId: line.leaveTypeId,
      closingMilli: line.closingMilli,
      carryMilli: line.carryMilli,
      lapseMilli: line.lapseMilli,
      encashMilli: line.encashMilli,
      legalEntityId: line.legalEntityId,
      departmentId: line.departmentId,
      createdBy: senderUserId,
    })),
  );
  await t.update(yearEndRunsResource, next!.id, { status: 'pending' });
  await submitForApproval(t, {
    entityType: YEAR_END_ENTITY,
    entityId: next!.id,
    makerId: senderUserId,
    title: `Leave year end, ${from.yearTo}`,
    facts: {},
  });
  await t.audit({
    action: 'leave.year_end.pass_on',
    entityType: AUDIT.yearEnd,
    entityId: next!.id,
    metadata: { from: from.id, lines: lines.length },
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
      applyRun(trusted, request.entityId, session.actor.userId),
    onRejected: async ({ trusted, request }) => close(trusted, request.entityId, 'rejected'),
    onSentBack: async ({ trusted, request }) => close(trusted, request.entityId, 'sent_back'),
    onWithdrawn: async ({ trusted, request }) => close(trusted, request.entityId, 'withdrawn'),
  });
}
