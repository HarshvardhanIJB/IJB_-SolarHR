import { and, desc, eq } from '@solarhr/db/orm';
import { payAssignments, salaryStructures, salaryStructureVersions } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  maskSensitive,
  NotFoundError,
  revealPermission,
  sealSensitive,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { PAY_REASONS, type PayReason } from './constants';
import {
  approvalIdsFor,
  cleanReason,
  employmentFacts,
  employmentFactsList,
  orgToday,
  ownPersonId,
  parsePaise,
  personFacts,
  requireDate,
  requirePermission,
  submitChange,
  type EmploymentFacts,
} from './common';
import { AUDIT, PAY_ASSIGNMENT, compensationPermissions as p } from './permissions';
import { bandPosition, policyBook, salaryBand, type BandPosition, type SalaryBand } from './policy';
import { defaultStructureFor, StructureInvalidError, versionInForce } from './structures';
import { validateAtPay } from './validate';

/*
 * Pay assignments: the annual pay of one employment on a structure version from a date. The amount
 * is stored only as an encrypted envelope (core's sensitive helper, kind `salary`). Every list and
 * response shows it masked. The full amount comes back only from `revealPayAssignment`, which needs
 * `sensitive.salary.reveal` in scope and a reason and writes an audit row first. Band position is
 * shown instead of numbers, and only in coarse steps: it is computed on the server and never
 * lets a reader work the amount out to the rupee.
 */

export const PAY_PURPOSE = 'pay_assignments.annual_pay';

export const assignmentInput = z.strictObject({
  structureVersionId: z.uuid().nullish(),
  /** Annual pay in paise, as text (the transport never carries bigint). */
  annualPay: z.string().regex(/^\d{1,15}$/),
  effectiveFrom: z.string(),
  reason: z.enum(PAY_REASONS),
  note: z.string().trim().max(300).nullish(),
});
export type AssignmentInput = z.input<typeof assignmentInput>;

/** Fifths of the band: the coarse position shown next to a masked amount. */
export interface BandPlace {
  state: BandPosition['state'];
  /** 1 (lowest fifth) to 5 (highest fifth); null outside the band. */
  fifth: number | null;
  band: { gradeCode: string; asOf: string } | null;
}

function coarse(position: BandPosition | null): Pick<BandPlace, 'state' | 'fifth'> | null {
  if (!position) return null;
  if (position.state !== 'within') return { state: position.state, fifth: null };
  return { state: 'within', fifth: Math.min(5, Math.floor(position.basisPoints / 2000) + 1) };
}

export interface AssignmentView {
  id: string;
  employmentId: string;
  structureVersionId: string;
  structureCode: string;
  structureName: string;
  versionNo: number;
  /** Always the mask: the amount is never part of a list or detail response. */
  amount: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  reason: PayReason;
  note: string | null;
  status: (typeof payAssignments.$inferSelect)['status'];
  requestedBy: string | null;
  approvalRequestId: string | null;
  /** Coarse place in the band of the employee's grade on the effective date. */
  place: BandPlace | null;
}

export interface PayOverview {
  employmentId: string;
  canManage: boolean;
  canReveal: boolean;
  gradeCode: string;
  current: AssignmentView | null;
  pending: AssignmentView | null;
  history: AssignmentView[];
  /** The grade's band on today's date (policy, not personal). */
  band: { minPaise: string; maxPaise: string } | null;
}

async function can(
  s: ScopedSession,
  permission: string,
  employmentId: string,
  asOf: string,
): Promise<boolean> {
  try {
    await employmentFacts(s, employmentId, asOf, permission);
    return true;
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof NotFoundError) return false;
    throw error;
  }
}

async function decryptAmount(s: ScopedSession, envelope: string): Promise<bigint> {
  return BigInt(
    await getFieldCipher().decrypt(envelope, { orgId: s.actor.orgId, purpose: PAY_PURPOSE }),
  );
}

async function place(
  s: ScopedSession,
  facts: EmploymentFacts,
  envelope: string,
  asOf: string,
): Promise<BandPlace | null> {
  const book = await policyBook(s);
  const band: SalaryBand | null = salaryBand(book, facts.gradeCode, asOf);
  if (!band) return null;
  const position = bandPosition(band, await decryptAmount(s, envelope));
  const c = coarse(position)!;
  return { ...c, band: { gradeCode: facts.gradeCode, asOf } };
}

/** The pay history of one employment: masked amounts, coarse band place, approval references. */
export async function payOverview(s: ScopedSession, employmentId: string): Promise<PayOverview> {
  requirePermission(s, p['compensation.pay.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = await employmentFacts(s, employmentId, today, p['compensation.pay.read']);
  const rows = await s.tx
    .select({
      a: payAssignments,
      code: salaryStructures.code,
      name: salaryStructures.name,
      versionNo: salaryStructureVersions.versionNo,
    })
    .from(payAssignments)
    .innerJoin(
      salaryStructureVersions,
      eq(salaryStructureVersions.id, payAssignments.structureVersionId),
    )
    .innerJoin(salaryStructures, eq(salaryStructures.id, salaryStructureVersions.structureId))
    .where(
      and(eq(payAssignments.orgId, s.actor.orgId), eq(payAssignments.employmentId, employmentId)),
    )
    .orderBy(desc(payAssignments.effectiveFrom), desc(payAssignments.createdAt));
  const approvals = await approvalIdsFor(
    s,
    PAY_ASSIGNMENT,
    rows.map((r) => r.a.id),
  );
  const views: AssignmentView[] = [];
  // One's own pay shows what was approved: nothing that waits or was refused.
  const own = (await ownPersonId(s)) === facts.personId;
  for (const { a, code, name, versionNo } of rows) {
    if (own && a.status !== 'active' && a.status !== 'superseded') continue;
    const atDate = await employmentFacts(
      s,
      employmentId,
      a.effectiveFrom,
      p['compensation.pay.read'],
    );
    views.push({
      id: a.id,
      employmentId: a.employmentId,
      structureVersionId: a.structureVersionId,
      structureCode: code,
      structureName: name,
      versionNo,
      amount: maskSensitive('salary', null),
      effectiveFrom: a.effectiveFrom,
      effectiveTo: a.effectiveTo,
      reason: a.reason as PayReason,
      note: a.note,
      status: a.status,
      requestedBy: a.createdBy,
      approvalRequestId: approvals.get(a.id) ?? null,
      place: await place(s, atDate, a.annualPayEnc, a.effectiveFrom),
    });
  }
  const inForce = views.find(
    (v) =>
      (v.status === 'active' || v.status === 'superseded') &&
      v.effectiveFrom <= today &&
      (v.effectiveTo === null || v.effectiveTo >= today),
  );
  const book = await policyBook(s);
  const band = salaryBand(book, facts.gradeCode, today);
  return {
    employmentId,
    canManage: await can(s, p['compensation.pay.manage'], employmentId, today),
    canReveal: await can(s, revealPermission('salary'), employmentId, today),
    gradeCode: facts.gradeCode,
    current: inForce ?? null,
    pending: views.find((v) => v.status === 'pending') ?? null,
    history: views.filter((v) => v.status !== 'pending' && v.id !== inForce?.id),
    band: band ? { minPaise: band.minPaise.toString(), maxPaise: band.maxPaise.toString() } : null,
  };
}

/** Proposes pay for an employment from a date; pending until a second person approves. */
export async function proposePayAssignment(
  s: ScopedSession,
  employmentId: string,
  raw: AssignmentInput,
): Promise<{ id: string; approvalRequestId: string }> {
  return proposeAssignmentAs(s, employmentId, raw, p['compensation.pay.manage'], 'Pay assignment');
}

/** Pay starts only while the person is employed. */
export function assertEmployedOn(
  facts: Pick<EmploymentFacts, 'startDate' | 'endDate'>,
  effectiveFrom: string,
): void {
  if (effectiveFrom < facts.startDate) throw new ValidationError('errors.compensation.beforeStart');
  if (facts.endDate && effectiveFrom > facts.endDate)
    throw new ValidationError('errors.compensation.afterEnd');
}

/** New pay from a date needs no other change waiting and no approved pay from that date or later. */
export async function assertPayLineFree(
  s: ScopedSession,
  employmentId: string,
  effectiveFrom: string,
): Promise<void> {
  const [pending] = await s.tx
    .select({ id: payAssignments.id })
    .from(payAssignments)
    .where(
      and(eq(payAssignments.employmentId, employmentId), eq(payAssignments.status, 'pending')),
    );
  if (pending) throw new ConflictError('errors.compensation.changePending');
  const [latest] = await s.tx
    .select({ from: payAssignments.effectiveFrom })
    .from(payAssignments)
    .where(and(eq(payAssignments.employmentId, employmentId), eq(payAssignments.status, 'active')))
    .orderBy(desc(payAssignments.effectiveFrom))
    .limit(1);
  if (latest && latest.from >= effectiveFrom)
    throw new ConflictError('errors.compensation.overlap');
}

/**
 * The one way a pending pay assignment is made. `permission` is what the caller holds and what
 * scopes the employment (pay management, or WP-38's revision proposal); `verb` titles the approval.
 */
export async function proposeAssignmentAs(
  s: ScopedSession,
  employmentId: string,
  raw: AssignmentInput,
  permission: string,
  verb: string,
  /** WP-38: a revision outside its grade band takes one more approval step (workflow data). */
  options: { outOfBand?: boolean } = {},
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, permission);
  const parsed = assignmentInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidAssignment');
  const input = parsed.data;
  const effectiveFrom = requireDate(input.effectiveFrom);
  const annual = parsePaise(input.annualPay);
  const facts = await employmentFacts(s, employmentId, effectiveFrom, permission);
  assertEmployedOn(facts, effectiveFrom);

  let version;
  if (input.structureVersionId) {
    const [row] = await s.tx
      .select()
      .from(salaryStructureVersions)
      .where(
        and(
          eq(salaryStructureVersions.orgId, s.actor.orgId),
          eq(salaryStructureVersions.id, input.structureVersionId),
        ),
      );
    if (!row) throw new NotFoundError();
    // The structure's version in force on the date, which must be the one chosen.
    version = await versionInForce(s, row.structureId, effectiveFrom);
    if (!version || version.id !== row.id)
      throw new ValidationError('errors.compensation.versionNotInForce');
  } else {
    const def = await defaultStructureFor(s, facts.gradeId, effectiveFrom);
    if (!def?.version) throw new ValidationError('errors.compensation.noDefaultStructure');
    version = def.version;
  }

  await assertPayLineFree(s, employmentId, effectiveFrom);

  // The wage rule at this pay: the structure must be valid for this amount, grade and state.
  const report = validateAtPay(await policyBook(s), {
    components: version.components,
    effectiveFrom,
    annualPaise: annual,
    gradeCode: facts.gradeCode,
    state: facts.stateCode,
  });
  if (!report.ok) throw new StructureInvalidError(report);

  const sealed = await sealSensitive(getFieldCipher(), {
    orgId: s.actor.orgId,
    kind: 'salary',
    purpose: PAY_PURPOSE,
    value: annual.toString(),
  });
  const [row] = await s.tx
    .insert(payAssignments)
    .values({
      orgId: s.actor.orgId,
      employmentId,
      structureVersionId: version.id,
      annualPayEnc: sealed.enc,
      effectiveFrom,
      reason: input.reason,
      note: input.note ?? null,
      status: 'pending',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: payAssignments.id });
  // No amount, not even a band place, in the audit entry.
  await s.audit({
    action: 'compensation.pay.propose',
    entityType: AUDIT.pay,
    entityId: employmentId,
    metadata: {
      recordId: row!.id,
      structureVersionId: version.id,
      effectiveFrom,
      reason: input.reason,
    },
  });
  const approval = await submitChange(s, {
    entityType: PAY_ASSIGNMENT,
    entityId: row!.id,
    verb,
    name: facts.personName,
    // Always stated: a step conditioned on a missing fact would apply to everything.
    facts: { ...personFacts(facts), outOfBand: options.outOfBand ? 'yes' : 'no' },
  });
  return { id: row!.id, approvalRequestId: approval.id };
}

export interface RevealedPay {
  annualPayPaise: string;
  monthlyPaise: string;
  /** Exact position in the band, in basis points (0 = minimum, 10 000 = maximum). */
  basisPoints: number | null;
  state: BandPosition['state'] | null;
}

/**
 * The annual amount in clear, for a user holding `sensitive.salary.reveal` in scope. A reason is
 * required and the audit row is written first, in the same transaction.
 */
export async function revealPayAssignment(
  s: ScopedSession,
  assignmentId: string,
  reason: string,
): Promise<RevealedPay> {
  const text = cleanReason(reason);
  requirePermission(s, p['compensation.pay.read']);
  const [row] = await s.tx
    .select()
    .from(payAssignments)
    .where(and(eq(payAssignments.orgId, s.actor.orgId), eq(payAssignments.id, assignmentId)));
  if (!row) throw new NotFoundError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = await employmentFacts(
    s,
    row.employmentId,
    row.effectiveFrom,
    p['compensation.pay.read'],
  );
  await employmentFacts(s, row.employmentId, today, revealPermission('salary'));
  if (!['active', 'superseded'].includes(row.status) && (await ownPersonId(s)) === facts.personId)
    throw new NotFoundError();
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.pay,
    entityId: row.employmentId,
    metadata: { field: 'annualPay', kind: 'salary', recordId: row.id, reason: text },
  });
  const amount = await decryptAmount(s, row.annualPayEnc);
  const band = salaryBand(await policyBook(s), facts.gradeCode, row.effectiveFrom);
  const position = band ? bandPosition(band, amount) : null;
  return {
    annualPayPaise: amount.toString(),
    monthlyPaise: (amount / 12n).toString(),
    basisPoints: position?.basisPoints ?? null,
    state: position?.state ?? null,
  };
}

/** The decrypted amount for machine use (payroll input, validation). Never returned to a user. */
export async function annualPayOf(
  s: ScopedSession,
  row: Pick<typeof payAssignments.$inferSelect, 'annualPayEnc'>,
): Promise<bigint> {
  return decryptAmount(s, row.annualPayEnc);
}

export interface AssignmentRow {
  employmentId: string;
  personId: string;
  personName: string;
  employeeCode: string | null;
  title: string;
  gradeCode: string;
  /** The assignment in force today (masked), or null when the employee has none. */
  current: {
    id: string;
    effectiveFrom: string;
    structureCode: string;
    place: BandPlace | null;
  } | null;
  /** A change waits for approval. */
  pending: { id: string; effectiveFrom: string; approvalRequestId: string | null } | null;
}

/** Everyone in scope with their pay status today. No amount, only the coarse band place. */
export async function listAssignmentRows(s: ScopedSession): Promise<AssignmentRow[]> {
  requirePermission(s, p['compensation.pay.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = (await employmentFactsList(s, today, p['compensation.pay.read'])).filter(
    (f) => f.startDate <= today && (f.endDate === null || f.endDate >= today),
  );
  if (facts.length === 0) return [];
  const rows = await s.tx
    .select({
      a: payAssignments,
      code: salaryStructures.code,
    })
    .from(payAssignments)
    .innerJoin(
      salaryStructureVersions,
      eq(salaryStructureVersions.id, payAssignments.structureVersionId),
    )
    .innerJoin(salaryStructures, eq(salaryStructures.id, salaryStructureVersions.structureId))
    .where(eq(payAssignments.orgId, s.actor.orgId));
  const approvals = await approvalIdsFor(
    s,
    PAY_ASSIGNMENT,
    rows.filter((r) => r.a.status === 'pending').map((r) => r.a.id),
  );
  const out: AssignmentRow[] = [];
  const me = await ownPersonId(s);
  for (const f of facts) {
    const mine = rows.filter((r) => r.a.employmentId === f.employmentId);
    const current = mine.find(
      (r) =>
        (r.a.status === 'active' || r.a.status === 'superseded') &&
        r.a.effectiveFrom <= today &&
        (r.a.effectiveTo === null || r.a.effectiveTo >= today),
    );
    const pending = f.personId === me ? undefined : mine.find((r) => r.a.status === 'pending');
    out.push({
      employmentId: f.employmentId,
      personId: f.personId,
      personName: f.personName,
      employeeCode: f.employeeCode,
      title: f.title,
      gradeCode: f.gradeCode,
      current: current
        ? {
            id: current.a.id,
            effectiveFrom: current.a.effectiveFrom,
            structureCode: current.code,
            place: await place(s, f, current.a.annualPayEnc, today),
          }
        : null,
      pending: pending
        ? {
            id: pending.a.id,
            effectiveFrom: pending.a.effectiveFrom,
            approvalRequestId: approvals.get(pending.a.id) ?? null,
          }
        : null,
    });
  }
  return out;
}
