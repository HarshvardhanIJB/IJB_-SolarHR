import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  payrollBankFiles,
  payrollBankLayouts,
  payrollPaymentEvents,
  payrollPayments,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { getRun, payrollRunToday, recordPayment, runsResource } from '@solarhr/module-payroll-run';
import { AUDIT, SEAL } from './constants';
import { can, namesOf, require_, T, unsealJson } from './context';
import { layoutSchema, parseResponse, type PaymentStatus } from './pure';
import { loadRegisterPeople } from './register';

/*
 * Payment status per person: sent, paid, failed or returned, with the bank's reason and date,
 * entered by hand or read from the bank's response file through the layout. A failed or returned
 * payment is made again in a new file for only that person (see `generateBankFiles` with personIds).
 * When everyone payable is paid the run's "pay" stage can be recorded from here.
 */

type Payment = typeof payrollPayments.$inferSelect;

export interface PaymentView {
  id: string;
  personId: string;
  personName: string;
  reference: string;
  attempt: number;
  status: Payment['status'];
  reason: string | null;
  statusDate: string | null;
  batchNo: number;
  fileStatus: 'generated' | 'released' | 'void';
  /** Paise as text; null without `payroll.result.read`. */
  amount: string | null;
  /** The latest attempt of this person (earlier ones are history). */
  latest: boolean;
}

export async function listPayments(
  s: ScopedSession,
  input: { runId: string },
): Promise<PaymentView[]> {
  require_(s, 'payroll.bankfile.read');
  await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollPayments)
    .where(and(eq(payrollPayments.orgId, s.actor.orgId), eq(payrollPayments.runId, input.runId)))
    .orderBy(asc(payrollPayments.createdAt));
  const files = await s.tx
    .select()
    .from(payrollBankFiles)
    .where(eq(payrollBankFiles.runId, input.runId));
  const file = new Map(files.map((f) => [f.id, f]));
  const names = await namesOf(
    s,
    rows.map((r) => r.personId),
  );
  const newest = new Map<string, number>();
  for (const r of rows) newest.set(r.personId, Math.max(newest.get(r.personId) ?? 0, r.attempt));
  const amounts = can(s, 'payroll.result.read');
  const out: PaymentView[] = [];
  for (const r of rows)
    out.push({
      id: r.id,
      personId: r.personId,
      personName: names.get(r.personId) ?? '',
      reference: r.reference,
      attempt: r.attempt,
      status: r.status,
      reason: r.reason,
      statusDate: r.statusDate,
      batchNo: file.get(r.bankFileId)?.batchNo ?? 0,
      fileStatus: (file.get(r.bankFileId)?.status ?? 'generated') as PaymentView['fileStatus'],
      amount: amounts ? T(await unsealJson<bigint>(s, SEAL.amount, r.amountEnc)) : null,
      latest: newest.get(r.personId) === r.attempt,
    });
  return out.sort((a, b) => a.personName.localeCompare(b.personName) || a.attempt - b.attempt);
}

const NEEDS_REASON = new Set<PaymentStatus>(['failed', 'returned']);

async function apply(
  s: ScopedSession,
  payment: Payment,
  change: {
    status: PaymentStatus;
    reason: string | null;
    date: string | null;
    bankReference?: string | null;
  },
  source: 'manual' | 'import',
): Promise<boolean> {
  if (payment.status === 'prepared' || payment.status === 'void')
    throw new ConflictError('errors.payrollOutputs.fileNotReleased');
  if (
    payment.status === change.status &&
    payment.reason === change.reason &&
    payment.statusDate === change.date
  )
    return false;
  await s.tx
    .update(payrollPayments)
    .set({
      status: change.status,
      reason: change.reason,
      statusDate: change.date,
      ...(change.bankReference ? { bankReference: change.bankReference } : {}),
    })
    .where(eq(payrollPayments.id, payment.id));
  await s.tx.insert(payrollPaymentEvents).values({
    orgId: s.actor.orgId,
    paymentId: payment.id,
    status: change.status,
    reason: change.reason,
    eventDate: change.date,
    source,
    actorId: s.actor.userId,
  });
  await s.audit({
    action: 'payroll.payment.status',
    entityType: AUDIT.payment,
    entityId: payment.id,
    metadata: { runId: payment.runId, from: payment.status, to: change.status, source },
  });
  return true;
}

function checkChange(
  change: { status: PaymentStatus; reason: string | null; date: string | null },
  today: string,
) {
  if (change.status === 'sent') {
    return;
  }
  if (!change.date || !/^\d{4}-\d{2}-\d{2}$/.test(change.date))
    throw new ValidationError('errors.core.badDate');
  if (change.date > today) throw new ValidationError('errors.payrollOutputs.dateInFuture');
  if (NEEDS_REASON.has(change.status) && (!change.reason || change.reason.trim().length < 3))
    throw new ValidationError('errors.payrollOutputs.reasonNeeded');
}

/** Marks one payment paid, failed or returned (with the bank's reason and the date), by hand. */
export async function recordPaymentStatus(
  s: ScopedSession,
  input: {
    paymentId: string;
    status: PaymentStatus;
    reason?: string | null | undefined;
    date?: string | null | undefined;
  },
  options: { now?: Date } = {},
): Promise<PaymentView[]> {
  require_(s, 'payroll.payment.record');
  const [payment] = await s.tx
    .select()
    .from(payrollPayments)
    .where(and(eq(payrollPayments.orgId, s.actor.orgId), eq(payrollPayments.id, input.paymentId)));
  if (!payment) throw new NotFoundError();
  await s.get(runsResource, payment.runId);
  const change = {
    status: input.status,
    reason: input.reason?.trim() || null,
    date: input.date ?? null,
  };
  checkChange(change, await payrollRunToday(s, options.now));
  await apply(s, payment, change, 'manual');
  await tryRecordRunPaid(s, payment.runId, options);
  return listPayments(s, { runId: payment.runId });
}

export interface ResponseImportResult {
  committed: boolean;
  applied: number;
  unchanged: number;
  unknownReferences: string[];
  problems: { line: number; code: string }[];
  rows: {
    reference: string;
    personName: string;
    status: PaymentStatus;
    reason: string | null;
    date: string | null;
  }[];
}

/**
 * Reads the bank's response file through a layout and sets each payment's status. With `commit` false
 * it only shows what would change (nothing is written).
 */
export async function importPaymentResponse(
  s: ScopedSession,
  input: { runId: string; layoutId: string; text: string; commit: boolean },
  options: { now?: Date } = {},
): Promise<ResponseImportResult> {
  require_(s, 'payroll.payment.record');
  await s.get(runsResource, input.runId);
  if (input.text.length > 2_000_000) throw new ValidationError('errors.excel.fileTooLarge');
  const [layoutRow] = await s.tx
    .select()
    .from(payrollBankLayouts)
    .where(
      and(eq(payrollBankLayouts.orgId, s.actor.orgId), eq(payrollBankLayouts.id, input.layoutId)),
    );
  if (!layoutRow) throw new NotFoundError();
  const layout = layoutSchema.parse(layoutRow.definition);
  if (!layout.response) throw new ValidationError('errors.payrollOutputs.noResponseLayout');
  const parsed = parseResponse(layout.response, input.text);
  const references = parsed.rows.map((r) => r.reference);
  const payments = references.length
    ? await s.tx
        .select()
        .from(payrollPayments)
        .where(
          and(
            eq(payrollPayments.orgId, s.actor.orgId),
            eq(payrollPayments.runId, input.runId),
            inArray(payrollPayments.reference, references),
          ),
        )
    : [];
  const byRef = new Map(payments.map((p) => [p.reference, p]));
  const names = await namesOf(
    s,
    payments.map((p) => p.personId),
  );
  const today = await payrollRunToday(s, options.now);
  const result: ResponseImportResult = {
    committed: input.commit,
    applied: 0,
    unchanged: 0,
    unknownReferences: [],
    problems: parsed.problems.map((p) => ({ line: p.line, code: p.code })),
    rows: [],
  };
  const todo: {
    payment: Payment;
    change: {
      status: PaymentStatus;
      reason: string | null;
      date: string | null;
      bankReference: string | null;
    };
  }[] = [];
  for (const row of parsed.rows) {
    const payment = byRef.get(row.reference);
    if (!payment) {
      result.unknownReferences.push(row.reference);
      continue;
    }
    const change = {
      status: row.status,
      reason: row.reason,
      date: row.date ?? (row.status === 'sent' ? null : today),
      bankReference: row.bankReference,
    };
    try {
      checkChange(change, today);
    } catch {
      result.problems.push({ line: row.line, code: 'BAD_STATUS' });
      continue;
    }
    result.rows.push({
      reference: row.reference,
      personName: names.get(payment.personId) ?? '',
      status: row.status,
      reason: row.reason,
      date: change.date,
    });
    todo.push({ payment, change });
  }
  if (!input.commit) return result;
  if (result.problems.length > 0 || result.unknownReferences.length > 0)
    throw new ValidationError('errors.payrollOutputs.importHasProblems');
  for (const { payment, change } of todo)
    if (await apply(s, payment, change, 'import')) result.applied += 1;
    else result.unchanged += 1;
  await s.audit({
    action: 'payroll.payment.imported',
    entityType: AUDIT.payment,
    entityId: input.runId,
    metadata: { applied: result.applied, unchanged: result.unchanged },
  });
  await tryRecordRunPaid(s, input.runId, options);
  return result;
}

export interface Settlement {
  payable: number;
  paid: number;
  sent: number;
  failed: number;
  returned: number;
  notInAFile: number;
  /** Everyone payable is paid: the run can be recorded as paid. */
  allPaid: boolean;
  /** The day the last payment cleared. */
  lastPaidOn: string | null;
  run: { status: string; canRecord: boolean; paidOn: string | null };
}

export async function settlement(s: ScopedSession, input: { runId: string }): Promise<Settlement> {
  require_(s, 'payroll.bankfile.read');
  const run = await s.get(runsResource, input.runId);
  const detail = await getRun(s, { runId: input.runId });
  const register = await loadRegisterPeople(s, input.runId);
  const payable = register.filter((p) => p.state === 'included' && p.payNet > 0n);
  const payments = await s.tx
    .select()
    .from(payrollPayments)
    .where(and(eq(payrollPayments.orgId, s.actor.orgId), eq(payrollPayments.runId, input.runId)));
  const latest = new Map<string, Payment>();
  for (const p of payments) {
    const was = latest.get(p.personId);
    if (!was || was.attempt < p.attempt) latest.set(p.personId, p);
  }
  const count = { paid: 0, sent: 0, failed: 0, returned: 0, notInAFile: 0 };
  let lastPaidOn: string | null = null;
  for (const p of payable) {
    const l = latest.get(p.personId);
    if (!l || l.status === 'void' || l.status === 'prepared') count.notInAFile += 1;
    else if (l.status === 'paid') {
      count.paid += 1;
      if (l.statusDate && (!lastPaidOn || l.statusDate > lastPaidOn)) lastPaidOn = l.statusDate;
    } else count[l.status as 'sent' | 'failed' | 'returned'] += 1;
  }
  const allPaid = payable.length > 0 && count.paid === payable.length;
  return {
    payable: payable.length,
    ...count,
    allPaid,
    lastPaidOn,
    run: {
      status: run.status,
      canRecord:
        allPaid &&
        run.status === 'locked' &&
        can(s, 'payroll.run.pay') &&
        detail.actorIds.lockedBy !== s.actor.userId,
      paidOn: run.paidOn ?? null,
    },
  };
}

/**
 * Records the run's "pay" stage once everyone payable is paid. Called after every status change when
 * the caller may (the payer cannot be the person who locked the run); also callable on its own.
 */
export async function recordRunPaid(
  s: ScopedSession,
  input: { runId: string },
  options: { now?: Date } = {},
) {
  const state = await settlement(s, input);
  if (!state.allPaid || !state.lastPaidOn)
    throw new ConflictError('errors.payrollOutputs.notEveryonePaid');
  const files = await s.tx
    .select({ batchNo: payrollBankFiles.batchNo })
    .from(payrollBankFiles)
    .where(and(eq(payrollBankFiles.runId, input.runId), eq(payrollBankFiles.status, 'released')));
  const batches = [...new Set(files.map((f) => f.batchNo))].sort((a, b) => a - b);
  return recordPayment(
    s,
    {
      runId: input.runId,
      paidOn: state.lastPaidOn,
      bankReference: `Bank file ${batches.join(', ')}`.slice(0, 60),
    },
    options.now ? { now: options.now } : {},
  );
}

async function tryRecordRunPaid(s: ScopedSession, runId: string, options: { now?: Date }) {
  if (!can(s, 'payroll.bankfile.read') || !can(s, 'payroll.run.pay')) return;
  const state = await settlement(s, { runId });
  if (state.run.canRecord) await recordRunPaid(s, { runId }, options);
}
