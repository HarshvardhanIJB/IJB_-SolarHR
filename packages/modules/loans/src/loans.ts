import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, or, isNull, gt, sql } from '@solarhr/db/orm';
import {
  approvalActions,
  approvalRequests,
  loanChanges,
  loanInstalments,
  loanRecoveries,
  loans,
  people,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  submitForApproval,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { z } from 'zod';
import {
  AUDIT,
  CHANGE_ENTITY,
  LOAN_ENTITY,
  LOAN_KINDS,
  MAX_INSTALMENTS,
  MAX_PAUSE_MONTHS,
  type ChangeKind,
  type InstalmentStatus,
  type LoanKind,
  type LoanStatus,
} from './constants';
import {
  orgToday,
  ownPerson,
  personLines,
  requirePermission,
  requireSeePerson,
  seatOn,
  visiblePeople,
} from './context';
import { loanPermissions as p } from './permissions';
import {
  addMonths,
  buildSchedule,
  endDates,
  isFirstOfMonth,
  monthStart,
  monthsApart,
} from './pure';

/*
 * Loans and salary advances (CMP-10). A person (or HR for them) asks; the approval engine decides
 * (someone other than the asker); a third person pays it out and records it; payroll then takes one
 * instalment a month (payroll.ts). Pause, early closure and write-off are each a request approved by a
 * separate user. There is no interest in this package.
 *
 * The schedule is fixed when the loan is asked for: equal instalments in paise, the last taking the
 * remainder, so they add up to the principal exactly (the database refuses an approval otherwise).
 * What a run takes is appended to `loan_recoveries` when the run is locked; nothing there is changed.
 */

export const loanInput = z.strictObject({
  /** On behalf of someone (needs `loans.loan.raise`); omitted: yourself. */
  personId: z.uuid().nullish(),
  kind: z.enum(LOAN_KINDS),
  /** Principal in paise, as text (the transport never carries bigint). */
  principal: z.string().regex(/^\d{1,13}$/),
  instalments: z.number().int().min(1).max(MAX_INSTALMENTS),
  /** First day of the month of the first instalment. */
  startMonth: z.string(),
  purpose: z.string().trim().min(5).max(200),
});
export type LoanInput = z.input<typeof loanInput>;

export const changeInput = z.strictObject({
  kind: z.enum(['pause', 'early_closure', 'write_off']),
  months: z.number().int().min(1).max(MAX_PAUSE_MONTHS).nullish(),
  reason: z.string().trim().min(5).max(300),
  /** Early closure: how it was repaid (cash, transfer or cheque reference). */
  reference: z.string().trim().max(120).nullish(),
});
export type ChangeInput = z.input<typeof changeInput>;

export type LoanRow = typeof loans.$inferSelect;

const subjectFacts = (
  personId: string,
  seat: { legalEntityId: string | null; departmentId: string | null },
) => ({
  subjectId: personId,
  ...(seat.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
  ...(seat.departmentId ? { departmentId: seat.departmentId } : {}),
});

async function submit(
  s: ScopedSession,
  entityType: string,
  entityId: string,
  title: string,
  facts: Record<string, string>,
) {
  return submitForApproval(s, {
    entityType,
    entityId,
    makerId: s.actor.userId!,
    title: title.slice(0, 200),
    facts,
  });
}

/** Asks for a loan or advance; pending until a second person approves. */
export async function requestLoan(
  s: ScopedSession,
  raw: LoanInput,
): Promise<{ id: string; serial: string; approvalRequestId: string }> {
  const parsed = loanInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.loans.invalidTerms');
  const input = parsed.data;
  const me = await ownPerson(s).catch(() => null);
  const onBehalf = Boolean(input.personId) && input.personId !== me?.personId;
  let personId: string;
  let personName: string;
  if (onBehalf) {
    requirePermission(s, p['loans.loan.raise']);
    personId = input.personId!;
    await requireSeePerson(s, personId, p['loans.loan.raise']);
    personName = (await personLines(s, [personId])).get(personId)?.fullName ?? 'Employee';
  } else {
    requirePermission(s, p['loans.loan.request']);
    const own = await ownPerson(s);
    personId = own.personId;
    personName = own.fullName;
  }
  const today = await orgToday(s.tx, s.actor.orgId);
  if (!isFirstOfMonth(input.startMonth) || input.startMonth < monthStart(today))
    throw new ValidationError('errors.loans.startMonth');
  const seat = await seatOn(s, personId, today);
  if (!seat) throw new ValidationError('errors.loans.noEmployment');
  const principal = BigInt(input.principal);
  let schedule;
  try {
    schedule = buildSchedule(principal, input.instalments, input.startMonth);
  } catch {
    throw new ValidationError('errors.loans.invalidTerms');
  }
  const id = randomUUID();
  const serial = `LN-${id.slice(0, 8).toUpperCase()}`;
  await s.tx.insert(loans).values({
    id,
    orgId: s.actor.orgId,
    personId,
    employmentId: seat.employmentId,
    legalEntityId: seat.legalEntityId,
    departmentId: seat.departmentId,
    serial,
    kind: input.kind,
    purpose: input.purpose,
    principalPaise: principal,
    instalmentCount: input.instalments,
    startMonth: input.startMonth,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  });
  await s.tx.insert(loanInstalments).values(
    schedule.map((l) => ({
      orgId: s.actor.orgId,
      loanId: id,
      no: l.no,
      dueMonth: l.dueMonth,
      amountPaise: l.amountPaise,
    })),
  );
  await s.audit({
    action: 'loans.loan.request',
    entityType: AUDIT.loan,
    entityId: id,
    after: {
      kind: input.kind,
      principal: principal.toString(),
      instalments: input.instalments,
      startMonth: input.startMonth,
      personId,
    },
  });
  const send = (title: string) => submit(s, LOAN_ENTITY, id, title, subjectFacts(personId, seat));
  const label = input.kind === 'advance' ? 'Salary advance' : 'Loan';
  const approval = await send(`${label} request: ${personName}`).catch((error: unknown) => {
    if (error instanceof ValidationError && error.code === 'errors.notifications.sensitiveContent')
      return send(`${label} request`);
    throw error;
  });
  return { id, serial, approvalRequestId: approval.id };
}

export interface LoanListRow {
  id: string;
  serial: string;
  personId: string;
  personName: string;
  employeeCode: string | null;
  kind: LoanKind;
  status: LoanStatus;
  principalPaise: string;
  instalmentCount: number;
  startMonth: string;
  /** What is still owed (principal less everything recovered, repaid or written off). */
  outstandingPaise: string;
  /** Asked for by a run but not taken for want of net pay; payroll carries it. */
  carriedPaise: string;
}

export async function outstandingByLoan(
  ex: Executor,
  orgId: string,
  loanIds: readonly string[],
  upTo?: string,
): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  if (loanIds.length === 0) return out;
  const rows = await ex
    .select({
      loanId: loanRecoveries.loanId,
      total: sql<string>`sum(${loanRecoveries.amountPaise})`,
    })
    .from(loanRecoveries)
    .where(
      and(
        eq(loanRecoveries.orgId, orgId),
        inArray(loanRecoveries.loanId, [...loanIds]),
        ...(upTo ? [lte(loanRecoveries.onDate, upTo)] : []),
      ),
    )
    .groupBy(loanRecoveries.loanId);
  for (const r of rows) out.set(r.loanId, BigInt(r.total));
  return out;
}

async function carriedByLoan(
  ex: Executor,
  orgId: string,
  loanIds: readonly string[],
): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  if (loanIds.length === 0) return out;
  const rows = await ex
    .select({
      loanId: loanInstalments.loanId,
      total: sql<string>`sum(${loanInstalments.carriedPaise})`,
    })
    .from(loanInstalments)
    .where(and(eq(loanInstalments.orgId, orgId), inArray(loanInstalments.loanId, [...loanIds])))
    .groupBy(loanInstalments.loanId);
  for (const r of rows) out.set(r.loanId, BigInt(r.total));
  return out;
}

/** Loans the caller may see (own, team or wider, by the role), newest first. */
export async function listLoans(
  s: ScopedSession,
  filter: { personId?: string | undefined; status?: LoanStatus | undefined } = {},
): Promise<LoanListRow[]> {
  requirePermission(s, p['loans.loan.read']);
  const rows = await s.tx
    .select()
    .from(loans)
    .where(
      and(
        eq(loans.orgId, s.actor.orgId),
        ...(filter.personId ? [eq(loans.personId, filter.personId)] : []),
        ...(filter.status ? [eq(loans.status, filter.status)] : []),
      ),
    )
    .orderBy(desc(loans.createdAt));
  const visible = await visiblePeople(
    s,
    rows.map((r) => r.personId),
    p['loans.loan.read'],
  );
  const mine = rows.filter((r) => visible.has(r.personId));
  const names = await personLines(
    s,
    mine.map((r) => r.personId),
  );
  const recovered = await outstandingByLoan(
    s.tx,
    s.actor.orgId,
    mine.map((r) => r.id),
  );
  const carried = await carriedByLoan(
    s.tx,
    s.actor.orgId,
    mine.map((r) => r.id),
  );
  return mine.map((r) => ({
    id: r.id,
    serial: r.serial,
    personId: r.personId,
    personName: names.get(r.personId)?.fullName ?? '',
    employeeCode: names.get(r.personId)?.employeeCode ?? null,
    kind: r.kind as LoanKind,
    status: r.status,
    principalPaise: r.principalPaise.toString(),
    instalmentCount: r.instalmentCount,
    startMonth: r.startMonth,
    outstandingPaise: (['disbursed', 'repaying'].includes(r.status)
      ? r.principalPaise - (recovered.get(r.id) ?? 0n)
      : ['closed', 'rejected', 'withdrawn'].includes(r.status)
        ? 0n
        : r.principalPaise
    ).toString(),
    carriedPaise: (carried.get(r.id) ?? 0n).toString(),
  }));
}

export interface LoanDetail extends LoanListRow {
  purpose: string;
  disbursedOn: string | null;
  disbursementReference: string | null;
  closedOn: string | null;
  closeReason: string | null;
  requestedBy: string | null;
  approvalRequestId: string | null;
  instalments: {
    id: string;
    no: number;
    dueMonth: string;
    amountPaise: string;
    status: InstalmentStatus;
    recoveredPaise: string;
    carriedPaise: string;
    carriedReason: string | null;
    runId: string | null;
  }[];
  /** First day of the last scheduled month, and of the month it is now expected to end. */
  plannedEndMonth: string | null;
  expectedEndMonth: string | null;
  recoveries: {
    id: string;
    kind: string;
    amountPaise: string;
    onDate: string;
    runId: string | null;
  }[];
  changes: {
    id: string;
    kind: ChangeKind;
    months: number | null;
    reason: string;
    reference: string | null;
    status: string;
    settledPaise: string | null;
    approvalRequestId: string | null;
    requestedBy: string | null;
  }[];
  /** What the caller may do now (the server decides again when they try). */
  can: { disburse: boolean; requestChange: boolean };
}

export async function getLoan(s: ScopedSession, loanId: string): Promise<LoanDetail> {
  requirePermission(s, p['loans.loan.read']);
  const [row] = await s.tx
    .select()
    .from(loans)
    .where(and(eq(loans.orgId, s.actor.orgId), eq(loans.id, loanId)));
  if (!row) throw new NotFoundError();
  await requireSeePerson(s, row.personId, p['loans.loan.read']);
  const [head] = (await listLoans(s, { personId: row.personId })).filter((l) => l.id === loanId);
  if (!head) throw new NotFoundError();
  const instalments = await s.tx
    .select()
    .from(loanInstalments)
    .where(eq(loanInstalments.loanId, loanId))
    .orderBy(asc(loanInstalments.no));
  const recoveries = await s.tx
    .select()
    .from(loanRecoveries)
    .where(eq(loanRecoveries.loanId, loanId))
    .orderBy(asc(loanRecoveries.onDate), asc(loanRecoveries.createdAt));
  const changes = await s.tx
    .select()
    .from(loanChanges)
    .where(eq(loanChanges.loanId, loanId))
    .orderBy(desc(loanChanges.createdAt));
  const approvals = await approvalIds(s, [
    { type: LOAN_ENTITY, ids: [loanId] },
    { type: CHANGE_ENTITY, ids: changes.map((c) => c.id) },
  ]);
  const pendingChange = changes.some((c) => c.status === 'pending');
  const me = s.actor.userId;
  const ends = endDates({
    dueMonths: instalments.filter((i) => i.status !== 'cancelled').map((i) => i.dueMonth),
    carriedPaise: instalments.reduce((sum, i) => sum + i.carriedPaise, 0n),
    instalmentPaise: row.principalPaise / BigInt(row.instalmentCount),
    lastRunOn: recoveries.at(-1)?.onDate ?? null,
  });
  return {
    ...head,
    plannedEndMonth: ends.planned,
    expectedEndMonth: row.status === 'closed' ? null : ends.expected,
    purpose: row.purpose,
    disbursedOn: row.disbursedOn,
    disbursementReference: row.disbursementReference,
    closedOn: row.closedOn,
    closeReason: row.closeReason,
    requestedBy: row.createdBy,
    approvalRequestId: approvals.get(loanId) ?? null,
    instalments: instalments.map((i) => ({
      id: i.id,
      no: i.no,
      dueMonth: i.dueMonth,
      amountPaise: i.amountPaise.toString(),
      status: i.status as InstalmentStatus,
      recoveredPaise: i.recoveredPaise.toString(),
      carriedPaise: i.carriedPaise.toString(),
      carriedReason: i.carriedReason,
      runId: i.runId,
    })),
    recoveries: recoveries.map((r) => ({
      id: r.id,
      kind: r.kind,
      amountPaise: r.amountPaise.toString(),
      onDate: r.onDate,
      runId: r.runId,
    })),
    changes: changes.map((c) => ({
      id: c.id,
      kind: c.kind as ChangeKind,
      months: c.months,
      reason: c.reason,
      reference: c.reference,
      status: c.status,
      settledPaise: c.settledPaise === null ? null : c.settledPaise.toString(),
      approvalRequestId: approvals.get(c.id) ?? null,
      requestedBy: c.createdBy,
    })),
    can: {
      disburse:
        hasPermission(s.actor, p['loans.loan.disburse']) &&
        row.status === 'approved' &&
        me !== row.createdBy &&
        me !== row.approvedBy &&
        !hadAHand(row, me) &&
        !(await isBorrower(s, row.personId)),
      requestChange:
        hasPermission(s.actor, p['loans.change.request']) &&
        ['disbursed', 'repaying'].includes(row.status) &&
        !pendingChange &&
        !(await isBorrower(s, row.personId)),
    },
  };
}

async function approvalIds(
  s: ScopedSession,
  groups: readonly { type: string; ids: readonly string[] }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const g of groups) {
    if (g.ids.length === 0) continue;
    const rows = await s.tx
      .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, g.type),
          inArray(approvalRequests.entityId, [...g.ids]),
        ),
      )
      .orderBy(asc(approvalRequests.submittedAt));
    for (const r of rows) out.set(r.entityId, r.id);
  }
  return out;
}

/** Whether this login asked for, decided (or was decided for) the approval of the loan. */
const hadAHand = (loan: Pick<LoanRow, 'approvalPartyIds'>, userId: string | null): boolean =>
  userId !== null && (loan.approvalPartyIds ?? []).includes(userId);

/** Whether the signed-in login is the person who owes the loan. */
async function isBorrower(s: ScopedSession, personId: string): Promise<boolean> {
  if (!s.actor.userId) return false;
  const [own] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.id, personId),
        eq(people.userId, s.actor.userId),
      ),
    );
  return Boolean(own);
}

/** The loan a change request belongs to, for someone who may see that loan. */
export async function loanOfChange(
  s: ScopedSession,
  changeId: string,
): Promise<{ loanId: string }> {
  requirePermission(s, p['loans.loan.read']);
  const [row] = await s.tx
    .select({ loanId: loanChanges.loanId, personId: loans.personId })
    .from(loanChanges)
    .innerJoin(loans, eq(loans.id, loanChanges.loanId))
    .where(and(eq(loanChanges.orgId, s.actor.orgId), eq(loanChanges.id, changeId)));
  if (!row) throw new NotFoundError();
  await requireSeePerson(s, row.personId, p['loans.loan.read']);
  return { loanId: row.loanId };
}

/** Records that an approved loan was paid out. Not by the person who asked, nor the one who approved. */
export async function disburseLoan(
  s: ScopedSession,
  loanId: string,
  input: { reference: string; paidOn: string },
): Promise<void> {
  requirePermission(s, p['loans.loan.disburse']);
  const reference = input.reference.trim();
  if (reference.length < 3 || reference.length > 120)
    throw new ValidationError('errors.loans.referenceRequired');
  const today = await orgToday(s.tx, s.actor.orgId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.paidOn) || input.paidOn > today)
    throw new ValidationError('errors.loans.paidOn');
  const [row] = await s.tx
    .select()
    .from(loans)
    .where(and(eq(loans.orgId, s.actor.orgId), eq(loans.id, loanId)))
    .for('update');
  if (!row) throw new NotFoundError();
  await requireSeePerson(s, row.personId, p['loans.loan.read']);
  if (row.status !== 'approved') throw new ConflictError('errors.loans.notApproved');
  if (!(await seatOn(s, row.personId, today))) throw new ConflictError('errors.loans.noEmployment');
  if (
    s.actor.userId === row.createdBy ||
    s.actor.userId === row.approvedBy ||
    hadAHand(row, s.actor.userId) ||
    (await isBorrower(s, row.personId))
  )
    throw new AccessDeniedError('errors.loans.payerSeparate');
  await s.tx
    .update(loans)
    .set({
      status: 'disbursed',
      disbursedOn: input.paidOn,
      disbursedBy: s.actor.userId,
      disbursementReference: reference,
      updatedBy: s.actor.userId,
    })
    .where(eq(loans.id, loanId));
  // Paid out after the month it was to start in: the whole schedule starts later, so that the months
  // already gone are not all taken from one salary.
  const late = monthsApart(row.startMonth, monthStart(input.paidOn));
  if (late > 0) {
    const parts = await s.tx
      .select({ id: loanInstalments.id, dueMonth: loanInstalments.dueMonth })
      .from(loanInstalments)
      .where(eq(loanInstalments.loanId, loanId));
    for (const part of parts)
      await s.tx
        .update(loanInstalments)
        .set({ dueMonth: addMonths(part.dueMonth, late) })
        .where(eq(loanInstalments.id, part.id));
  }
  await s.audit({
    action: 'loans.loan.disburse',
    entityType: AUDIT.loan,
    entityId: loanId,
    after: { status: 'disbursed', paidOn: input.paidOn, principal: row.principalPaise.toString() },
  });
}

/** Asks to pause, close early or write off a loan; each is approved by a separate user. */
export async function requestChange(
  s: ScopedSession,
  loanId: string,
  raw: ChangeInput,
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, p['loans.change.request']);
  const parsed = changeInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.loans.invalidChange');
  const input = parsed.data;
  const [loan] = await s.tx
    .select()
    .from(loans)
    .where(and(eq(loans.orgId, s.actor.orgId), eq(loans.id, loanId)))
    .for('update');
  if (!loan) throw new NotFoundError();
  await requireSeePerson(s, loan.personId, p['loans.change.request']);
  if (!['disbursed', 'repaying'].includes(loan.status))
    throw new ConflictError('errors.loans.notRunning');
  const [pending] = await s.tx
    .select({ id: loanChanges.id })
    .from(loanChanges)
    .where(and(eq(loanChanges.loanId, loanId), eq(loanChanges.status, 'pending')));
  if (pending) throw new ConflictError('errors.loans.changePending');
  // Nobody changes what they owe themselves: no pause, no early closure, no write-off.
  if (await isBorrower(s, loan.personId)) throw new AccessDeniedError('errors.loans.ownLoan');
  const parts = await s.tx
    .select({ status: loanInstalments.status })
    .from(loanInstalments)
    .where(eq(loanInstalments.loanId, loanId));
  let asked: bigint | null = null;
  if (input.kind === 'pause') {
    if (!input.months) throw new ValidationError('errors.loans.invalidChange');
    if (!parts.some((i) => i.status === 'scheduled'))
      throw new ConflictError('errors.loans.nothingToPause');
  } else {
    // Payroll still carries a shortfall of this loan: closing now would take it twice. Once the
    // person has left, payroll takes nothing more, and the balance can be settled.
    if (
      parts.some((i) => i.status === 'short') &&
      (await seatOn(s, loan.personId, await orgToday(s.tx, s.actor.orgId)))
    )
      throw new ConflictError('errors.loans.carriedPending');
    if (input.kind === 'early_closure' && (input.reference ?? '').length < 3)
      throw new ValidationError('errors.loans.referenceRequired');
    const owed =
      loan.principalPaise -
      ((await outstandingByLoan(s.tx, s.actor.orgId, [loanId])).get(loanId) ?? 0n);
    if (owed <= 0n) throw new ConflictError('errors.loans.nothingOwed');
    asked = owed;
  }
  const [row] = await s.tx
    .insert(loanChanges)
    .values({
      orgId: s.actor.orgId,
      loanId,
      kind: input.kind,
      months: input.kind === 'pause' ? input.months! : null,
      reason: input.reason,
      reference: input.kind === 'early_closure' ? (input.reference ?? null) : null,
      askedPaise: asked,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: loanChanges.id });
  await s.audit({
    action: `loans.change.request`,
    entityType: AUDIT.change,
    entityId: row!.id,
    after: { loanId, kind: input.kind, months: input.months ?? null },
  });
  const seat = { legalEntityId: loan.legalEntityId, departmentId: loan.departmentId };
  const approval = await submit(
    s,
    CHANGE_ENTITY,
    row!.id,
    `Loan change request: ${loan.serial}`,
    subjectFacts(loan.personId, seat),
  );
  return { id: row!.id, approvalRequestId: approval.id };
}

/** Everyone the caller may raise a loan for (HR on behalf of someone), by name. */
export async function raisablePeople(
  s: ScopedSession,
): Promise<{ personId: string; fullName: string; employeeCode: string | null }[]> {
  requirePermission(s, p['loans.loan.raise']);
  const cond = await personCondition(s, p['loans.loan.raise']);
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(cond, eq(people.active, true)))
    .limit(500);
  const lines = await personLines(
    s,
    rows.map((r) => r.id),
  );
  return [...lines.values()]
    .map((l) => ({ personId: l.personId, fullName: l.fullName, employeeCode: l.employeeCode }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

export interface OutstandingBalance {
  totalPaise: bigint;
  loans: { loanId: string; serial: string; kind: LoanKind; outstandingPaise: bigint }[];
}

/**
 * What a person still owes on loans and advances on a date: the principal of each loan paid out by
 * then, less everything recovered, repaid or written off by then. For a leaver's final settlement
 * (WP-37 reads this; it is not wired in here). Needs `loans.balance.read`.
 */
export async function outstandingLoanBalance(
  s: ScopedSession,
  personId: string,
  date: string,
): Promise<OutstandingBalance> {
  requirePermission(s, p['loans.balance.read']);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError('errors.loans.badDate');
  await requireSeePerson(s, personId, p['loans.balance.read']);
  const rows = await s.tx
    .select()
    .from(loans)
    .where(
      and(
        eq(loans.orgId, s.actor.orgId),
        eq(loans.personId, personId),
        inArray(loans.status, ['disbursed', 'repaying', 'closed']),
        lte(loans.disbursedOn, date),
        or(isNull(loans.closedOn), gt(loans.closedOn, date)),
      ),
    );
  const taken = await outstandingByLoan(
    s.tx,
    s.actor.orgId,
    rows.map((r) => r.id),
    date,
  );
  const list = rows
    .map((r) => ({
      loanId: r.id,
      serial: r.serial,
      kind: r.kind as LoanKind,
      outstandingPaise: r.principalPaise - (taken.get(r.id) ?? 0n),
    }))
    .filter((l) => l.outstandingPaise > 0n);
  return { totalPaise: list.reduce((sum, l) => sum + l.outstandingPaise, 0n), loans: list };
}

// ---------------------------------------------------------------------------- approval outcomes

async function lockLoan(context: ApprovalOutcomeContext) {
  const { trusted, request } = context;
  const [loan] = await trusted.tx
    .select()
    .from(loans)
    .where(and(eq(loans.orgId, request.orgId), eq(loans.id, request.entityId)))
    .for('update');
  if (!loan || loan.status !== 'requested') throw new ConflictError('errors.loans.notPending');
  return loan;
}

export async function onLoanApproved(context: ApprovalOutcomeContext): Promise<void> {
  const { session, trusted, request } = context;
  const loan = await lockLoan(context);
  if (!(await seatOn(trusted, loan.personId, await orgToday(trusted.tx, request.orgId))))
    throw new ConflictError('errors.loans.noEmployment');
  // A delegate who approves does so for someone: neither of them may pay the loan out.
  const actions = await trusted.tx
    .select({ actorId: approvalActions.actorId, onBehalfOfId: approvalActions.onBehalfOfId })
    .from(approvalActions)
    .where(and(eq(approvalActions.requestId, request.id), eq(approvalActions.action, 'approve')));
  const parties = [
    request.makerId,
    request.submittedBy,
    session.actor.userId,
    ...actions.flatMap((a) => [a.actorId, a.onBehalfOfId]),
  ].filter((x): x is string => Boolean(x));
  await trusted.tx
    .update(loans)
    .set({
      status: 'approved',
      approvalPartyIds: [...new Set(parties)],
      approvedAt: new Date(),
      approvedBy: session.actor.userId,
      updatedBy: session.actor.userId,
    })
    .where(eq(loans.id, loan.id));
  await session.audit({
    action: 'loans.loan.approve',
    entityType: AUDIT.loan,
    entityId: loan.id,
    after: { status: 'approved', requestId: request.id },
  });
}

async function settleLoan(context: ApprovalOutcomeContext, status: 'rejected' | 'withdrawn') {
  const { session, trusted, request } = context;
  const [row] = await trusted.tx
    .update(loans)
    .set({ status, updatedBy: session.actor.userId })
    .where(
      and(
        eq(loans.orgId, request.orgId),
        eq(loans.id, request.entityId),
        eq(loans.status, 'requested'),
      ),
    )
    .returning({ id: loans.id });
  if (row)
    await session.audit({
      action: `loans.loan.${status}`,
      entityType: AUDIT.loan,
      entityId: row.id,
      after: { status, requestId: request.id },
    });
}
export const onLoanRejected = (c: ApprovalOutcomeContext) => settleLoan(c, 'rejected');
export const onLoanWithdrawn = (c: ApprovalOutcomeContext) => settleLoan(c, 'withdrawn');

export async function onChangeApproved(context: ApprovalOutcomeContext): Promise<void> {
  const { session, trusted, request } = context;
  const [change] = await trusted.tx
    .select()
    .from(loanChanges)
    .where(and(eq(loanChanges.orgId, request.orgId), eq(loanChanges.id, request.entityId)))
    .for('update');
  if (!change || change.status !== 'pending') throw new ConflictError('errors.loans.notPending');
  const [loan] = await trusted.tx
    .select()
    .from(loans)
    .where(eq(loans.id, change.loanId))
    .for('update');
  if (!loan || !['disbursed', 'repaying'].includes(loan.status))
    throw new ConflictError('errors.loans.notRunning');
  const today = await orgToday(trusted.tx, request.orgId);
  let settled: bigint | null = null;
  if (change.kind === 'pause') {
    await trusted.tx.execute(
      sql`update loan_instalments
             set due_month = (due_month + make_interval(months => ${change.months!}))::date,
                 updated_at = now()
           where loan_id = ${loan.id}::uuid and status = 'scheduled'`,
    );
  } else {
    const short = await trusted.tx
      .select({ id: loanInstalments.id })
      .from(loanInstalments)
      .where(and(eq(loanInstalments.loanId, loan.id), eq(loanInstalments.status, 'short')))
      .limit(1);
    if (short.length > 0 && (await seatOn(trusted, loan.personId, today)))
      throw new ConflictError('errors.loans.carriedPending');
    const owed =
      loan.principalPaise -
      ((await outstandingByLoan(trusted.tx, request.orgId, [loan.id])).get(loan.id) ?? 0n);
    if (owed <= 0n) throw new ConflictError('errors.loans.nothingOwed');
    // What was repaid or given up was judged on a figure: payroll may have taken some since.
    if (change.askedPaise !== owed) throw new ConflictError('errors.loans.balanceChanged');
    settled = owed;
    await trusted.tx.insert(loanRecoveries).values({
      orgId: request.orgId,
      loanId: loan.id,
      kind: change.kind,
      amountPaise: owed,
      onDate: today,
      createdBy: session.actor.userId,
    });
    await trusted.tx
      .update(loanInstalments)
      .set({ status: 'cancelled', carriedPaise: 0n, carriedReason: null })
      .where(
        and(
          eq(loanInstalments.loanId, loan.id),
          inArray(loanInstalments.status, ['scheduled', 'short']),
        ),
      );
    await trusted.tx
      .update(loans)
      .set({
        status: 'closed',
        closeReason: change.kind === 'early_closure' ? 'early' : 'written_off',
        closedOn: today,
        updatedBy: session.actor.userId,
      })
      .where(eq(loans.id, loan.id));
  }
  await trusted.tx
    .update(loanChanges)
    .set({
      status: 'approved',
      decidedAt: new Date(),
      settledPaise: settled,
      updatedBy: session.actor.userId,
    })
    .where(eq(loanChanges.id, change.id));
  await session.audit({
    action: `loans.change.${change.kind}`,
    entityType: AUDIT.change,
    entityId: change.id,
    after: {
      loanId: loan.id,
      kind: change.kind,
      months: change.months,
      settled: settled === null ? null : settled.toString(),
    },
  });
}

async function settleChange(context: ApprovalOutcomeContext, status: 'rejected' | 'withdrawn') {
  const { session, trusted, request } = context;
  await trusted.tx
    .update(loanChanges)
    .set({ status, decidedAt: new Date(), updatedBy: session.actor.userId })
    .where(
      and(
        eq(loanChanges.orgId, request.orgId),
        eq(loanChanges.id, request.entityId),
        eq(loanChanges.status, 'pending'),
      ),
    );
}
export const onChangeRejected = (c: ApprovalOutcomeContext) => settleChange(c, 'rejected');
export const onChangeWithdrawn = (c: ApprovalOutcomeContext) => settleChange(c, 'withdrawn');
