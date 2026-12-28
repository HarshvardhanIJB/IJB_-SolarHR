import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  leaveAdjustments,
  leaveLedgerEntries,
  leaveRequests,
  leaveTypes,
  people,
  rulePacks,
  ruleVersions,
} from '@solarhr/db';
import {
  ConflictError,
  ValidationError,
  defineApprovalEntity,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT, ADJUSTMENT_ENTITY, WAITING_STATUSES } from './constants';
import { heldEncashmentMilli } from './encashment';
import { listLeaveTypes, typeIneligibility } from './leave-types';
import { leavePermissions as p } from './permissions';
import { orgToday, personFacts, requireVisiblePerson, trustedSession } from './person';
import { policyBook, readLeavePolicy } from './policy';
import { adjustmentsResource, ledgerResource } from './resources';
import {
  availableMilli,
  creditRemainders,
  leaveYearOf,
  previousLeaveYear,
  sumBalance,
  type CreditRemainder,
  type ExplanationStep,
  type LedgerLine,
  type YearStart,
} from './pure';
import { reopen } from './reopen';
import { readLeaveSettings } from './settings';
import { isYearClosed, takenByOpenYearEnd } from './year-end';

/*
 * The balance ledger (LVE-03). Entries are only ever added (a trigger refuses edits and deletes); a
 * balance is their sum. Every entry carries the explanation and the rule version ids that produced
 * it, and writes an audit row. Manual adjustments are decided through the approval engine.
 */

export type LedgerRow = typeof leaveLedgerEntries.$inferSelect;

export interface NewLedgerEntry {
  personId: string;
  leaveTypeId: string;
  kind: LedgerRow['kind'];
  milliDays: number;
  effectiveOn: string;
  expiresOn?: string | null;
  sourceType: LedgerRow['sourceType'];
  sourceId?: string | null;
  idempotencyKey: string;
  explanation: ExplanationStep[];
  versionIds?: readonly string[];
  legalEntityId: string | null;
  departmentId: string | null;
  createdBy: string | null;
}

/** Adds one entry; a repeated idempotency key adds nothing and returns `duplicate`. Takes the trusted session. */
export async function postLedgerEntry(
  t: ScopedSession,
  entry: NewLedgerEntry,
): Promise<{ id: string | null; duplicate: boolean }> {
  const [row] = await t.tx
    .insert(leaveLedgerEntries)
    .values({
      orgId: t.actor.orgId,
      personId: entry.personId,
      leaveTypeId: entry.leaveTypeId,
      kind: entry.kind,
      milliDays: entry.milliDays,
      effectiveOn: entry.effectiveOn,
      expiresOn: entry.expiresOn ?? null,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId ?? null,
      idempotencyKey: entry.idempotencyKey,
      explanation: entry.explanation,
      versionIds: [...(entry.versionIds ?? [])],
      legalEntityId: entry.legalEntityId,
      departmentId: entry.departmentId,
      createdBy: entry.createdBy,
    })
    .onConflictDoNothing({ target: [leaveLedgerEntries.orgId, leaveLedgerEntries.idempotencyKey] })
    .returning({ id: leaveLedgerEntries.id });
  if (!row) return { id: null, duplicate: true };
  await t.audit({
    action: `leave.ledger.${entry.kind}`,
    entityType: AUDIT.ledger,
    entityId: row.id,
    after: {
      personId: entry.personId,
      leaveTypeId: entry.leaveTypeId,
      milliDays: entry.milliDays,
      sourceType: entry.sourceType,
      effectiveOn: entry.effectiveOn,
    },
  });
  return { id: row.id, duplicate: false };
}

const toLine = (row: LedgerRow): LedgerLine => ({
  id: row.id,
  kind: row.kind as LedgerLine['kind'],
  milliDays: row.milliDays,
  effectiveOn: row.effectiveOn,
  expiresOn: row.expiresOn,
  sourceId: row.sourceId,
});

/** The ledger lines of a person (optionally one type), read by the trusted session after the caller's scope was checked. */
export async function ledgerLines(
  t: ScopedSession,
  personId: string,
  leaveTypeId?: string,
): Promise<{ row: LedgerRow; line: LedgerLine }[]> {
  const rows = await t.tx
    .select()
    .from(leaveLedgerEntries)
    .where(
      and(
        eq(leaveLedgerEntries.orgId, t.actor.orgId),
        eq(leaveLedgerEntries.personId, personId),
        leaveTypeId ? eq(leaveLedgerEntries.leaveTypeId, leaveTypeId) : undefined,
      ),
    )
    .orderBy(asc(leaveLedgerEntries.effectiveOn), asc(leaveLedgerEntries.createdAt));
  return rows.map((row) => ({ row, line: toLine(row) }));
}

export interface BalanceView {
  leaveTypeId: string;
  code: string;
  name: string;
  category: string;
  paid: boolean;
  halfDaysAllowed: boolean;
  accrues: boolean;
  documentAfterDays: number | null;
  /** The balance is tracked in the ledger (the policy checks it, it accrues, or it was credited). */
  tracked: boolean;
  /** The person may apply for this type on `asOf`. */
  eligible: boolean;
  ineligibleReason: 'gender' | 'employmentType' | 'policy' | 'noPolicy' | null;
  balanceMilli: number;
  availableMilli: number;
  pendingMilli: number;
  accruedYearMilli: number;
  takenYearMilli: number;
  /** Credits that lapse and still have days left, soonest first. */
  expiring: CreditRemainder[];
}

/**
 * Balances of one person by leave type as of a date: the sum of the ledger, what is available (not
 * past an expiry), what waits for approval, and what was accrued and taken in the calendar year.
 * Needs `leave.balance.read` for the person.
 */
export async function balancesFor(
  s: ScopedSession,
  input: { personId: string; asOf: string },
): Promise<BalanceView[]> {
  await requireVisiblePerson(s, input.personId, p['leave.balance.read']);
  const t = trustedSession(s);
  const types = await listLeaveTypes(t, { asOf: input.asOf });
  const facts = (await personFacts(t, [input.personId], input.asOf)).get(input.personId);
  const directory = await loadDirectory(t, [input.personId], input.asOf, input.asOf);
  const seat = directory.seatOf(input.personId, input.asOf);
  const book = await policyBook(t);
  const all = await ledgerLines(t, input.personId);
  // What waits for approval and the leave year's changes in one statement: the busiest screens ask
  // for balances, and their number of queries is budgeted.
  const read = await t.tx.execute<{
    pending: { typeId: string; milli: number }[];
    starts: YearStart[];
  }>(sql`
    select
      coalesce((select json_agg(json_build_object('typeId', p.leave_type_id, 'milli', p.milli))
        from (select leave_type_id, sum(milli_days)::int as milli from leave_requests
               where org_id = ${s.actor.orgId}::uuid and person_id = ${input.personId}::uuid
                 and status in ('pending', 'sent_back')
               group by leave_type_id) p), '[]'::json) as pending,
      coalesce((select json_agg(json_build_object('from', y.effective_from, 'month', y.start_month)
                  order by y.effective_from)
        from leave_year_starts y
       where y.org_id = ${s.actor.orgId}::uuid and y.status = 'approved'), '[]'::json) as starts`);
  const pending = read.rows[0]?.pending ?? [];
  const year = leaveYearOf(input.asOf, read.rows[0]?.starts ?? []);
  const out: BalanceView[] = [];
  for (const type of types) {
    const version = type.version;
    if (!version) continue;
    const mine = all.filter((x) => x.row.leaveTypeId === type.id);
    const lines = mine.map((x) => x.line);
    const policy = readLeavePolicy(book, {
      gradeCode: seat?.gradeCode ?? null,
      typeCode: type.code,
      date: input.asOf,
    });
    let reason: BalanceView['ineligibleReason'] = facts
      ? typeIneligibility(version, facts)
      : 'employmentType';
    if (!reason && !policy) reason = 'noPolicy';
    if (!reason && policy && !policy.eligible) reason = 'policy';
    const inYear = mine.filter(
      (x) => x.row.effectiveOn >= year.from && x.row.effectiveOn <= year.to,
    );
    out.push({
      leaveTypeId: type.id,
      code: type.code,
      name: type.name,
      category: type.category,
      paid: version.paid,
      halfDaysAllowed: version.halfDaysAllowed,
      accrues: version.accrues,
      documentAfterDays: version.documentAfterDays,
      tracked:
        lines.length > 0 ||
        version.accrues ||
        type.category === 'comp_off' ||
        type.category === 'rotation' ||
        (policy?.balanceCheck ?? false),
      eligible: reason === null,
      ineligibleReason: reason,
      balanceMilli: sumBalance(lines),
      availableMilli: availableMilli(lines, input.asOf),
      pendingMilli: pending.find((r) => r.typeId === type.id)?.milli ?? 0,
      accruedYearMilli: inYear
        .filter((x) => x.row.kind === 'credit')
        .reduce((sum, x) => sum + x.row.milliDays, 0),
      takenYearMilli: -inYear
        .filter((x) => x.row.kind === 'debit' && x.row.sourceType !== 'encashment')
        .reduce((sum, x) => sum + x.row.milliDays, 0),
      expiring: creditRemainders(lines)
        .filter((c) => c.remainingMilli > 0 && c.expiresOn >= input.asOf)
        .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn)),
    });
  }
  return out;
}

export interface LedgerEntryView {
  id: string;
  kind: LedgerRow['kind'];
  milliDays: number;
  /** The balance after this entry (entries in date order). */
  runningMilli: number;
  effectiveOn: string;
  expiresOn: string | null;
  sourceType: LedgerRow['sourceType'];
  sourceId: string | null;
  explanation: ExplanationStep[];
  versionIds: string[];
  /** The rule versions named above, in words: the pack's name and when that version took effect. */
  rules: Record<string, { label: string; effectiveFrom: string } | null>;
}

/** The ledger of one person and leave type, newest first, with the explanation of each entry. */
export async function ledgerFor(
  s: ScopedSession,
  input: { personId: string; leaveTypeId: string },
): Promise<LedgerEntryView[]> {
  await requireVisiblePerson(s, input.personId, p['leave.balance.read']);
  const t = trustedSession(s);
  const rows = await ledgerLines(t, input.personId, input.leaveTypeId);
  const wanted = [
    ...new Set(
      rows.flatMap(({ row }) => [
        ...row.versionIds,
        ...row.explanation.flatMap((x) => x.versionIds),
      ]),
    ),
  ];
  const resolved = new Map<string, { label: string; effectiveFrom: string }>();
  if (wanted.length > 0) {
    const found = await t.tx
      .select({
        key: ruleVersions.versionKey,
        from: ruleVersions.effectiveFrom,
        label: rulePacks.label,
      })
      .from(ruleVersions)
      .innerJoin(
        rulePacks,
        and(eq(rulePacks.orgId, ruleVersions.orgId), eq(rulePacks.key, ruleVersions.packKey)),
      )
      .where(and(eq(ruleVersions.orgId, s.actor.orgId), inArray(ruleVersions.versionKey, wanted)));
    for (const f of found) resolved.set(f.key, { label: f.label, effectiveFrom: f.from });
  }
  let running = 0;
  const views = rows.map(({ row }) => {
    running += row.milliDays;
    return {
      id: row.id,
      kind: row.kind,
      milliDays: row.milliDays,
      runningMilli: running,
      effectiveOn: row.effectiveOn,
      expiresOn: row.expiresOn,
      sourceType: row.sourceType,
      sourceId: row.sourceId,
      explanation: row.explanation,
      versionIds: row.versionIds,
      rules: Object.fromEntries(
        [...new Set([...row.versionIds, ...row.explanation.flatMap((x) => x.versionIds)])].map(
          (id) => [id, resolved.get(id) ?? null],
        ),
      ),
    };
  });
  return views.reverse();
}

// ---------------------------------------------------------------------------------------------
// Manual adjustments

export type AdjustmentRow = typeof leaveAdjustments.$inferSelect;

export interface AdjustmentRequest {
  personId: string;
  leaveTypeId: string;
  /** Thousandths of a day, positive or negative. */
  milliDays: number;
  reason: string;
  /** Which leave year it corrects; the current one unless said. */
  leaveYear?: 'current' | 'previous' | undefined;
}

/**
 * A correction that takes days away leaves the balance at nothing or more once everything already
 * spoken for has gone: days held to be paid and, where last year is still to be closed, what that
 * close will remove (counting this correction, if it is of that year) and the leave waiting.
 */
async function assertNotBelowZero(
  t: ScopedSession,
  input: {
    personId: string;
    leaveTypeId: string;
    milliDays: number;
    leaveYearFrom: string | null;
    gradeCode: string | null;
    today: string;
  },
): Promise<void> {
  if (input.milliDays >= 0) return;
  const lines = (await ledgerLines(t, input.personId, input.leaveTypeId)).map((x) => x.line);
  let left =
    availableMilli(lines, input.today) -
    (await heldEncashmentMilli(t, input.personId, input.leaveTypeId)) +
    input.milliDays;
  const [type] = await t.tx
    .select({ code: leaveTypes.code })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, t.actor.orgId), eq(leaveTypes.id, input.leaveTypeId)));
  const policy = readLeavePolicy(await policyBook(t), {
    gradeCode: input.gradeCode,
    typeCode: type!.code,
    date: input.today,
  });
  const last = previousLeaveYear(input.today, (await readLeaveSettings(t)).yearStarts);
  const taken = await takenByOpenYearEnd(t, {
    personId: input.personId,
    leaveTypeId: input.leaveTypeId,
    capMilli: policy?.capMilli ?? 0,
    from: input.today,
    oldYearMilli:
      input.leaveYearFrom !== null && input.leaveYearFrom <= last.from ? input.milliDays : 0,
  });
  if (taken !== null) {
    const waiting = await t.tx
      .select({ milli: leaveRequests.milliDays })
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.orgId, t.actor.orgId),
          eq(leaveRequests.personId, input.personId),
          eq(leaveRequests.leaveTypeId, input.leaveTypeId),
          inArray(leaveRequests.status, [...WAITING_STATUSES]),
        ),
      );
    left -= taken + waiting.reduce((sum, r) => sum + r.milli, 0);
  }
  if (left < 0) throw new ConflictError('errors.leave.adjustmentBelowZero');
}

/** Asks for a manual change to a balance. Needs `leave.adjustment.request`; another person approves. */
export async function requestAdjustment(
  s: ScopedSession,
  input: AdjustmentRequest,
  options: { now?: Date } = {},
): Promise<AdjustmentRow> {
  const at = options.now ?? clockNow();
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new ValidationError('errors.leave.reasonLength');
  if (
    !Number.isInteger(input.milliDays) ||
    input.milliDays === 0 ||
    Math.abs(input.milliDays) > 365_000
  ) {
    throw new ValidationError('errors.leave.badAdjustment');
  }
  const t = trustedSession(s);
  await requireVisiblePerson(s, input.personId, p['leave.adjustment.request']);
  const [type] = await t.tx
    .select({ id: leaveTypes.id, category: leaveTypes.category })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, s.actor.orgId), eq(leaveTypes.id, input.leaveTypeId)));
  if (!type) throw new ValidationError('errors.leave.unknownType');
  if (type.category === 'unpaid') throw new ValidationError('errors.leave.noBalanceForType');
  const today = await orgToday(s, at);
  const { yearStarts } = await readLeaveSettings(t);
  const year =
    input.leaveYear === 'previous'
      ? previousLeaveYear(today, yearStarts)
      : leaveYearOf(today, yearStarts);
  if (await isYearClosed(t, input.personId, input.leaveTypeId, year.from)) {
    throw new ConflictError('errors.leave.yearClosed');
  }
  const seat = (await loadDirectory(t, [input.personId], today, today)).seatOf(
    input.personId,
    today,
  );
  await assertNotBelowZero(t, {
    personId: input.personId,
    leaveTypeId: input.leaveTypeId,
    milliDays: input.milliDays,
    leaveYearFrom: year.from,
    gradeCode: seat?.gradeCode ?? null,
    today,
  });
  const row = await s.create(adjustmentsResource, {
    personId: input.personId,
    leaveTypeId: input.leaveTypeId,
    milliDays: input.milliDays,
    leaveYearFrom: year.from,
    reason,
    legalEntityId: seat?.legalEntityId ?? null,
    departmentId: seat?.departmentId ?? null,
    status: 'pending',
  });
  await submitForApproval(
    s,
    {
      entityType: ADJUSTMENT_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: 'Leave balance adjustment',
      facts: {
        subjectId: input.personId,
        ...(seat?.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
        ...(seat?.departmentId ? { departmentId: seat.departmentId } : {}),
      },
    },
    { now: at },
  );
  return row;
}

export interface AdjustmentView extends AdjustmentRow {
  personName: string;
  typeName: string;
  approvalRequestId: string | null;
}

export async function listAdjustments(
  s: ScopedSession,
  filter: { status?: AdjustmentRow['status'][]; personId?: string } = {},
): Promise<AdjustmentView[]> {
  const rows = await s.list(adjustmentsResource, {
    where: and(
      filter.status ? inArray(leaveAdjustments.status, filter.status) : undefined,
      filter.personId ? eq(leaveAdjustments.personId, filter.personId) : undefined,
    ),
    orderBy: [desc(leaveAdjustments.createdAt)],
    limit: 500,
  });
  return decorate(s, rows, ADJUSTMENT_ENTITY);
}

/** Adds the person's name, the type's name and the approval request to open to rows. */
async function decorate<R extends { id: string; personId: string; leaveTypeId: string }>(
  s: ScopedSession,
  rows: R[],
  entityType: string | readonly string[],
): Promise<(R & { personName: string; typeName: string; approvalRequestId: string | null })[]> {
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(people.id, [...new Set(rows.map((r) => r.personId))]),
      ),
    );
  const types = await t.tx
    .select({ id: leaveTypes.id, name: leaveTypes.name })
    .from(leaveTypes)
    .where(
      and(
        eq(leaveTypes.orgId, s.actor.orgId),
        inArray(leaveTypes.id, [...new Set(rows.map((r) => r.leaveTypeId))]),
      ),
    );
  const requests = await t.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        inArray(
          approvalRequests.entityType,
          typeof entityType === 'string' ? [entityType] : [...entityType],
        ),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const typeOf = new Map(types.map((n) => [n.id, n.name]));
  const requestOf = new Map(requests.map((r) => [r.entityId, r.id]));
  return rows.map((row) => ({
    ...row,
    personName: nameOf.get(row.personId) ?? '',
    typeName: typeOf.get(row.leaveTypeId) ?? '',
    approvalRequestId: requestOf.get(row.id) ?? null,
  }));
}

export { decorate as decorateWithApproval };

/** An adjustment sent back and resubmitted is pending again before it is decided. */
async function reopenAdjustment(t: ScopedSession, id: string): Promise<void> {
  const [row] = await t.tx
    .select({ status: leaveAdjustments.status })
    .from(leaveAdjustments)
    .where(and(eq(leaveAdjustments.orgId, t.actor.orgId), eq(leaveAdjustments.id, id)));
  if (row) await reopen(row, () => t.update(adjustmentsResource, id, { status: 'pending' }));
}

/** Declares the adjustment approval entity once, at import. */
export function registerAdjustmentApproval(): void {
  defineApprovalEntity({
    entityType: ADJUSTMENT_ENTITY,
    subject: 'person',
    readPermission: p['leave.adjustment.read'],
    onApproved: async ({ session, trusted, request }) => {
      await reopenAdjustment(trusted, request.entityId);
      const [row] = await trusted.tx
        .select()
        .from(leaveAdjustments)
        .where(
          and(
            eq(leaveAdjustments.orgId, trusted.actor.orgId),
            eq(leaveAdjustments.id, request.entityId),
          ),
        );
      if (!row) throw new ValidationError('errors.leave.notFound');
      const today = await orgToday(trusted);
      // Closed while this waited: the year end can no longer count it where it says.
      if (
        row.leaveYearFrom &&
        (await isYearClosed(trusted, row.personId, row.leaveTypeId, row.leaveYearFrom))
      ) {
        throw new ConflictError('errors.leave.yearClosed');
      }
      const seat = (await loadDirectory(trusted, [row.personId], today, today)).seatOf(
        row.personId,
        today,
      );
      await assertNotBelowZero(trusted, {
        personId: row.personId,
        leaveTypeId: row.leaveTypeId,
        milliDays: row.milliDays,
        leaveYearFrom: row.leaveYearFrom,
        gradeCode: seat?.gradeCode ?? null,
        today,
      });
      await trusted.update(adjustmentsResource, row.id, {
        status: 'approved',
        decidedAt: new Date(),
      });
      await postLedgerEntry(trusted, {
        personId: row.personId,
        leaveTypeId: row.leaveTypeId,
        kind: 'adjustment',
        milliDays: row.milliDays,
        effectiveOn: today,
        sourceType: 'adjustment',
        sourceId: row.id,
        idempotencyKey: `adjustment:${row.id}`,
        explanation: [
          { code: 'adjustment.manual', params: { milliDays: row.milliDays }, versionIds: [] },
        ],
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
        createdBy: session.actor.userId,
      });
    },
    onRejected: async ({ trusted, request }) => {
      await reopenAdjustment(trusted, request.entityId);
      await trusted.update(adjustmentsResource, request.entityId, {
        status: 'rejected',
        decidedAt: new Date(),
      });
    },
    onSentBack: async ({ trusted, request }) => {
      await reopenAdjustment(trusted, request.entityId);
      await trusted.update(adjustmentsResource, request.entityId, { status: 'sent_back' });
    },
    onWithdrawn: async ({ trusted, request }) => {
      await trusted.update(adjustmentsResource, request.entityId, {
        status: 'withdrawn',
        decidedAt: new Date(),
      });
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Everyone's balances, for the balances screen

export interface BalanceOverview {
  asOf: string;
  types: { id: string; code: string; name: string; category: string }[];
  rows: { personId: string; personName: string; balances: Record<string, number> }[];
}

/**
 * The balance of every leave type for the people the caller may see (the sum of each person's
 * ledger). People with no ledger entries are absent. Needs `leave.balance.read`.
 */
export async function balancesOverview(
  s: ScopedSession,
  input: { asOf: string },
): Promise<BalanceOverview> {
  const scope = await s.where(ledgerResource, p['leave.balance.read']);
  const sums = await s.tx
    .select({
      personId: leaveLedgerEntries.personId,
      typeId: leaveLedgerEntries.leaveTypeId,
      milli: sql<number>`sum(${leaveLedgerEntries.milliDays})::int`,
    })
    .from(leaveLedgerEntries)
    .where(scope)
    .groupBy(leaveLedgerEntries.personId, leaveLedgerEntries.leaveTypeId);
  const t = trustedSession(s);
  const types = (await listLeaveTypes(t, { asOf: input.asOf })).filter(
    (x) => x.category !== 'unpaid' && x.version,
  );
  if (sums.length === 0) {
    return {
      asOf: input.asOf,
      types: types.map((x) => ({ id: x.id, code: x.code, name: x.name, category: x.category })),
      rows: [],
    };
  }
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(people.id, [...new Set(sums.map((r) => r.personId))]),
      ),
    );
  const rows = new Map<string, BalanceOverview['rows'][number]>();
  for (const row of sums) {
    const have = rows.get(row.personId) ?? {
      personId: row.personId,
      personName: names.find((n) => n.id === row.personId)?.name ?? '',
      balances: {},
    };
    have.balances[row.typeId] = row.milli;
    rows.set(row.personId, have);
  }
  return {
    asOf: input.asOf,
    types: types.map((x) => ({ id: x.id, code: x.code, name: x.name, category: x.category })),
    rows: [...rows.values()].sort((a, b) => a.personName.localeCompare(b.personName)),
  };
}

/** What is left of a person's comp off that was earned by working a day: credit by credit. */
export interface UnusedCompOff {
  leaveTypeId: string;
  /** The day worked (from the claim behind the credit). */
  earnedOn: string;
  remainingMilli: number;
}

/** Needs `leave.balance.read` for the person. */
export async function unusedCompOff(
  s: ScopedSession,
  input: { personId: string; asOf: string },
): Promise<UnusedCompOff[]> {
  await requireVisiblePerson(s, input.personId, p['leave.balance.read']);
  const t = trustedSession(s);
  const types = (await listLeaveTypes(t, { asOf: input.asOf })).filter(
    (x) => x.category === 'comp_off',
  );
  if (types.length === 0) return [];
  const all = await ledgerLines(t, input.personId);
  const out: UnusedCompOff[] = [];
  for (const type of types) {
    const mine = all.filter((x) => x.row.leaveTypeId === type.id);
    // Days given back by cancelled or shortened leave are not new days: they go back to where the
    // request's own debit took them from, so the release is netted against that debit first.
    const released = new Map<string, number>();
    for (const x of mine)
      if (x.row.sourceType === 'request_release' && x.row.sourceId)
        released.set(x.row.sourceId, (released.get(x.row.sourceId) ?? 0) + x.row.milliDays);
    const netted = mine
      .filter((x) => !(x.row.sourceType === 'request_release' && x.row.sourceId))
      .map((x) => {
        const back = x.row.sourceType === 'request' ? released.get(x.row.sourceId ?? '') : 0;
        return back ? { ...x.line, milliDays: Math.min(0, x.line.milliDays + back) } : x.line;
      });
    for (const left of creditRemainders(netted, { neverLapsing: true })) {
      if (left.remainingMilli === 0) continue;
      const row = mine.find((x) => x.row.id === left.id)!.row;
      const worked =
        row.sourceType === 'comp_off'
          ? (row.explanation as { params?: { workDate?: unknown } }[] | null)?.[0]?.params?.workDate
          : undefined;
      // A balance brought in or added by HR has no day worked behind it, and is not listed.
      if (typeof worked !== 'string') continue;
      out.push({ leaveTypeId: type.id, earnedOn: worked, remainingMilli: left.remainingMilli });
    }
  }
  return out;
}
