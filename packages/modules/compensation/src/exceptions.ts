import { and, desc, eq } from '@solarhr/db/orm';
import { allowanceExceptions } from '@solarhr/db';
import {
  getFieldCipher,
  maskSensitive,
  revealPermission,
  sealSensitive,
  ValidationError,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import {
  approvalIdsFor,
  cleanReason,
  employmentFacts,
  employmentFactsList,
  orgToday,
  parsePaise,
  personFacts,
  requireDate,
  requirePermission,
  submitChange,
} from './common';
import { ALLOWANCE_KEYS, PER_DAY_ALLOWANCES, type AllowanceKey } from './packs';
import { ALLOWANCE_EXCEPTION, AUDIT, compensationPermissions as p } from './permissions';
import { entitlements, policyBook } from './policy';

/*
 * Allowance exceptions (CMP-04): a request for an allowance beyond the entitlement of the grade,
 * with a reason and a period, decided through the approval engine. The requested amount is sealed
 * like pay and shown masked; the list says whether it is above the entitlement without saying by
 * how much. An approved exception does not change the grade policy: it is a dated record that
 * payroll and the offer package read.
 */

export const EXCEPTION_PURPOSE = 'allowance_exceptions.amount';

export const exceptionInput = z.strictObject({
  allowanceKey: z.enum(ALLOWANCE_KEYS),
  /** Requested paise per month (per day for the daily allowance), as text. */
  amount: z.string().regex(/^\d{1,12}$/),
  reason: z.string().trim().min(5).max(300),
  fromDate: z.string(),
  toDate: z.string(),
});
export type ExceptionInput = z.input<typeof exceptionInput>;

export interface ExceptionView {
  id: string;
  employmentId: string;
  personName: string;
  gradeCode: string;
  allowanceKey: AllowanceKey;
  perDay: boolean;
  amount: string;
  /** Whether the request is above the grade's entitlement (never by how much). */
  aboveEntitlement: boolean | null;
  reason: string;
  fromDate: string;
  toDate: string;
  status: (typeof allowanceExceptions.$inferSelect)['status'];
  requestedBy: string | null;
  approvalRequestId: string | null;
}

async function decrypt(s: ScopedSession, envelope: string): Promise<bigint> {
  return BigInt(
    await getFieldCipher().decrypt(envelope, { orgId: s.actor.orgId, purpose: EXCEPTION_PURPOSE }),
  );
}

export async function requestException(
  s: ScopedSession,
  employmentId: string,
  raw: ExceptionInput,
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, p['compensation.exception.manage']);
  const parsed = exceptionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidException');
  const input = parsed.data;
  const fromDate = requireDate(input.fromDate);
  const toDate = requireDate(input.toDate);
  if (toDate < fromDate) throw new ValidationError('errors.compensation.badPeriod');
  const amount = parsePaise(input.amount);
  const facts = await employmentFacts(
    s,
    employmentId,
    fromDate,
    p['compensation.exception.manage'],
  );
  const sealed = await sealSensitive(getFieldCipher(), {
    orgId: s.actor.orgId,
    kind: 'salary',
    purpose: EXCEPTION_PURPOSE,
    value: amount.toString(),
  });
  const [row] = await s.tx
    .insert(allowanceExceptions)
    .values({
      orgId: s.actor.orgId,
      employmentId,
      allowanceKey: input.allowanceKey,
      amountEnc: sealed.enc,
      reason: input.reason,
      fromDate,
      toDate,
      status: 'pending',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: allowanceExceptions.id });
  await s.audit({
    action: 'compensation.exception.request',
    entityType: AUDIT.exception,
    entityId: employmentId,
    metadata: { recordId: row!.id, allowance: input.allowanceKey, fromDate, toDate },
  });
  const approval = await submitChange(s, {
    entityType: ALLOWANCE_EXCEPTION,
    entityId: row!.id,
    verb: `Allowance exception (${input.allowanceKey})`,
    name: facts.personName,
    facts: personFacts(facts),
  });
  return { id: row!.id, approvalRequestId: approval.id };
}

export async function listExceptions(
  s: ScopedSession,
  filter: { employmentId?: string | undefined } = {},
): Promise<ExceptionView[]> {
  requirePermission(s, p['compensation.exception.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const people = await employmentFactsList(s, today, p['compensation.exception.read']);
  const byId = new Map(people.map((f) => [f.employmentId, f]));
  const rows = await s.tx
    .select()
    .from(allowanceExceptions)
    .where(
      and(
        eq(allowanceExceptions.orgId, s.actor.orgId),
        filter.employmentId ? eq(allowanceExceptions.employmentId, filter.employmentId) : undefined,
      ),
    )
    .orderBy(desc(allowanceExceptions.createdAt));
  const approvals = await approvalIdsFor(
    s,
    ALLOWANCE_EXCEPTION,
    rows.map((r) => r.id),
  );
  const book = await policyBook(s);
  const out: ExceptionView[] = [];
  for (const r of rows) {
    const facts = byId.get(r.employmentId);
    if (!facts) continue; // not in this viewer's scope
    const key = r.allowanceKey as AllowanceKey;
    const amount = await decrypt(s, r.amountEnc);
    const entitled = entitlements(book, facts.gradeCode, r.fromDate).find((e) => e.key === key);
    const limit = entitled
      ? entitled.perDay
        ? Object.values(entitled.byTier ?? {}).reduce<bigint | null>(
            (max, v) => (max === null || v > max ? v : max),
            null,
          )
        : entitled.paise
      : null;
    out.push({
      id: r.id,
      employmentId: r.employmentId,
      personName: facts.personName,
      gradeCode: facts.gradeCode,
      allowanceKey: key,
      perDay: PER_DAY_ALLOWANCES.includes(key),
      amount: maskSensitive('salary', null),
      aboveEntitlement: limit === null ? null : amount > limit,
      reason: r.reason,
      fromDate: r.fromDate,
      toDate: r.toDate,
      status: r.status,
      requestedBy: r.createdBy,
      approvalRequestId: approvals.get(r.id) ?? null,
    });
  }
  return out;
}

/** The requested amount in clear (`sensitive.salary.reveal`, a reason, audited first). */
export async function revealException(
  s: ScopedSession,
  id: string,
  reason: string,
): Promise<{ amountPaise: string }> {
  const text = cleanReason(reason);
  requirePermission(s, p['compensation.exception.read']);
  const [row] = await s.tx
    .select()
    .from(allowanceExceptions)
    .where(and(eq(allowanceExceptions.orgId, s.actor.orgId), eq(allowanceExceptions.id, id)));
  if (!row) throw new NotFoundError();
  const today = await orgToday(s.tx, s.actor.orgId);
  await employmentFacts(s, row.employmentId, today, p['compensation.exception.read']);
  await employmentFacts(s, row.employmentId, today, revealPermission('salary'));
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.exception,
    entityId: row.employmentId,
    metadata: { field: 'amount', kind: 'salary', recordId: row.id, reason: text },
  });
  return { amountPaise: (await decrypt(s, row.amountEnc)).toString() };
}
