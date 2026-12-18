import { and, desc, eq, inArray } from '@solarhr/db/orm';
import {
  departments,
  incrementCycles,
  incrementItems,
  payAssignments,
  payRevisions,
  salaryStructureVersions,
} from '@solarhr/db';
import {
  approveRequest,
  ConflictError,
  getFieldCipher,
  hasPermission,
  maskSensitive,
  NotFoundError,
  rejectRequest,
  sealSensitive,
  ValidationError,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { PAY_PURPOSE, annualPayOf, assertEmployedOn, assertPayLineFree } from './assignments';
import {
  approvalIdsFor,
  closeCurrent,
  employmentFacts,
  employmentFactsList,
  orgToday,
  ownPersonId,
  parsePaise,
  personFacts,
  requireDate,
  requirePermission,
  submitChange,
} from './common';
import { AUDIT, INCREMENT_ITEM, compensationPermissions as p } from './permissions';
import { bandPosition, policyBook, salaryBand } from './policy';
import { assertTaxYearOpen, assignmentInForce } from './revisions';
import { StructureInvalidError, versionInForce } from './structures';
import { validateAtPay } from './validate';

/*
 * Increment cycle planning (CMP-09), kept lean. HR opens a cycle with an effective date and a budget
 * (the most it may add to annual pay). A manager proposes a percentage for each person of their team;
 * the proposal is an approval request like any other, so the manager cannot approve it. HR approves
 * or rejects many at once; approving one makes the pay revision (effective on the cycle's date, dated
 * letter queued) and counts its rise against the budget, refused when it would go over.
 * Amounts are sealed like pay and never shown; a manager sees the percentage they proposed.
 */

const ITEM_PURPOSE = 'increment_items.amount';

async function seal(s: { actor: { orgId: string } }, value: bigint): Promise<string> {
  const sealed = await sealSensitive(getFieldCipher(), {
    orgId: s.actor.orgId,
    kind: 'salary',
    purpose: ITEM_PURPOSE,
    value: value.toString(),
  });
  return sealed.enc;
}

async function unseal(s: { actor: { orgId: string } }, envelope: string): Promise<bigint> {
  return BigInt(
    await getFieldCipher().decrypt(envelope, { orgId: s.actor.orgId, purpose: ITEM_PURPOSE }),
  );
}

export const cycleInput = z.strictObject({
  name: z.string().trim().min(3).max(80),
  effectiveFrom: z.string(),
  /** Most the cycle may add to annual pay, in paise, as text. */
  budget: z.string().regex(/^\d{1,15}$/),
});

export const incrementInput = z.strictObject({
  /** Rise in basis points of annual pay (800 = 8 %). A cycle never lowers pay. */
  basisPoints: z.number().int().min(0).max(10000),
  note: z.string().trim().max(300).nullish(),
  /** Required, in the proposer's own words, when the new pay is outside the grade band. */
  exceptionNote: z.string().trim().max(300).nullish(),
});

export interface CycleRow {
  id: string;
  name: string;
  effectiveFrom: string;
  status: string;
  counts: { pending: number; applied: number; rejected: number; withdrawn: number };
  /** Budget, used and waiting amounts in paise as text: only for those who manage cycles. */
  budgetPaise: string | null;
  usedPaise: string | null;
  waitingPaise: string | null;
}

export async function createCycle(
  s: ScopedSession,
  raw: z.input<typeof cycleInput>,
): Promise<{ id: string }> {
  requirePermission(s, p['compensation.increment.manage']);
  const parsed = cycleInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.increments.invalid');
  const effectiveFrom = requireDate(parsed.data.effectiveFrom);
  const today = await orgToday(s.tx, s.actor.orgId);
  await assertTaxYearOpen(s, effectiveFrom, today);
  const budget = parsed.data.budget === '0' ? 0n : parsePaise(parsed.data.budget);
  const [dup] = await s.tx
    .select({ id: incrementCycles.id })
    .from(incrementCycles)
    .where(
      and(eq(incrementCycles.orgId, s.actor.orgId), eq(incrementCycles.name, parsed.data.name)),
    );
  if (dup) throw new ConflictError('errors.increments.nameTaken');
  const [row] = await s.tx
    .insert(incrementCycles)
    .values({
      orgId: s.actor.orgId,
      name: parsed.data.name,
      effectiveFrom,
      budgetPaise: budget,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: incrementCycles.id });
  await s.audit({
    action: 'compensation.increment.cycle_open',
    entityType: AUDIT.cycle,
    entityId: row!.id,
    metadata: { name: parsed.data.name, effectiveFrom },
  });
  return { id: row!.id };
}

export async function closeCycle(s: ScopedSession, cycleId: string): Promise<void> {
  requirePermission(s, p['compensation.increment.manage']);
  const [cycle] = await s.tx
    .select()
    .from(incrementCycles)
    .where(and(eq(incrementCycles.orgId, s.actor.orgId), eq(incrementCycles.id, cycleId)))
    .for('update');
  if (!cycle) throw new NotFoundError();
  if (cycle.status === 'closed') return;
  const waiting = await s.tx
    .select({ id: incrementItems.id })
    .from(incrementItems)
    .where(and(eq(incrementItems.cycleId, cycleId), eq(incrementItems.status, 'pending')))
    .limit(1);
  if (waiting.length > 0) throw new ConflictError('errors.increments.pendingItems');
  await s.tx
    .update(incrementCycles)
    .set({ status: 'closed', closedAt: new Date(), updatedBy: s.actor.userId })
    .where(eq(incrementCycles.id, cycleId));
  await s.audit({
    action: 'compensation.increment.cycle_close',
    entityType: AUDIT.cycle,
    entityId: cycleId,
    metadata: { name: cycle.name },
  });
}

async function sums(
  s: ScopedSession,
  cycleId: string,
): Promise<{ used: bigint; waiting: bigint; counts: CycleRow['counts'] }> {
  const rows = await s.tx
    .select({
      status: incrementItems.status,
      increaseEnc: incrementItems.increaseEnc,
      personId: incrementItems.personId,
    })
    .from(incrementItems)
    .where(and(eq(incrementItems.orgId, s.actor.orgId), eq(incrementItems.cycleId, cycleId)));
  const counts = { pending: 0, applied: 0, rejected: 0, withdrawn: 0 };
  let used = 0n;
  let waiting = 0n;
  // A proposal about oneself that still waits is counted in nothing one can read.
  const me = await ownPersonId(s);
  for (const r of rows) {
    if (r.personId === me && r.status !== 'applied') continue;
    counts[r.status as keyof typeof counts] += 1;
    if (r.status === 'applied') used += await unseal(s, r.increaseEnc);
    if (r.status === 'pending') waiting += await unseal(s, r.increaseEnc);
  }
  return { used, waiting, counts };
}

export async function listCycles(s: ScopedSession): Promise<CycleRow[]> {
  requirePermission(s, p['compensation.increment.read']);
  const manage = hasPermission(s.actor, p['compensation.increment.manage']);
  const cycles = await s.tx
    .select()
    .from(incrementCycles)
    .where(eq(incrementCycles.orgId, s.actor.orgId))
    .orderBy(desc(incrementCycles.effectiveFrom), desc(incrementCycles.createdAt));
  const out: CycleRow[] = [];
  for (const c of cycles) {
    const total = manage ? await sums(s, c.id) : null;
    out.push({
      id: c.id,
      name: c.name,
      effectiveFrom: c.effectiveFrom,
      status: c.status,
      counts: total?.counts ?? { pending: 0, applied: 0, rejected: 0, withdrawn: 0 },
      budgetPaise: manage ? c.budgetPaise.toString() : null,
      usedPaise: total ? total.used.toString() : null,
      waitingPaise: total ? total.waiting.toString() : null,
    });
  }
  return out;
}

export interface ItemRow {
  id: string;
  employmentId: string;
  personId: string;
  personName: string;
  employeeCode: string | null;
  title: string;
  gradeCode: string;
  basisPoints: number;
  status: string;
  note: string | null;
  outOfBand: boolean;
  exceptionNote: string | null;
  proposedBy: string | null;
  approvalRequestId: string | null;
  revisionId: string | null;
  /** Always the mask. */
  amount: string;
}

/** A department's proposals taken together, for someone who may not see them person by person. */
export interface UnitTotal {
  departmentId: string | null;
  department: string;
  proposals: number;
  /** The rise in annual pay, in paise; null where so few people would give one person's away. */
  risePaise: string | null;
}

/** Fewer people than this in a unit: its total would be one person's figure. */
export const MIN_UNIT_PEOPLE = 3;

export interface CycleDetail {
  cycle: CycleRow;
  canManage: boolean;
  canPropose: boolean;
  items: ItemRow[];
  /** Filled when some proposals in scope are not shown person by person. */
  units: UnitTotal[];
}

async function unitTotals(
  s: ScopedSession,
  rows: readonly (typeof incrementItems.$inferSelect)[],
): Promise<UnitTotal[]> {
  const counted = rows.filter((r) => r.status === 'pending' || r.status === 'applied');
  const ids = [...new Set(counted.map((r) => r.departmentId).filter((id) => id !== null))];
  const names = ids.length
    ? await s.tx
        .select({ id: departments.id, name: departments.name })
        .from(departments)
        .where(and(eq(departments.orgId, s.actor.orgId), inArray(departments.id, ids)))
    : [];
  const out: UnitTotal[] = [];
  for (const departmentId of [...new Set(counted.map((r) => r.departmentId))]) {
    const mine = counted.filter((r) => r.departmentId === departmentId);
    let rise = 0n;
    for (const r of mine) rise += await unseal(s, r.increaseEnc);
    out.push({
      departmentId,
      department: names.find((n) => n.id === departmentId)?.name ?? '—',
      proposals: mine.length,
      risePaise: mine.length >= MIN_UNIT_PEOPLE ? rise.toString() : null,
    });
  }
  return out.sort((a, b) => a.department.localeCompare(b.department));
}

export async function cycleDetail(s: ScopedSession, cycleId: string): Promise<CycleDetail> {
  requirePermission(s, p['compensation.increment.read']);
  const cycles = await listCycles(s);
  const cycle = cycles.find((c) => c.id === cycleId);
  if (!cycle) throw new NotFoundError();
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = await employmentFactsList(s, today, p['compensation.increment.read']);
  // A team scope includes oneself: one's own proposal is never listed, waiting or refused.
  const me = await ownPersonId(s);
  const byEmployment = new Map(
    facts.filter((f) => f.personId !== me).map((f) => [f.employmentId, f]),
  );
  const rows = byEmployment.size
    ? await s.tx
        .select()
        .from(incrementItems)
        .where(
          and(
            eq(incrementItems.orgId, s.actor.orgId),
            eq(incrementItems.cycleId, cycleId),
            inArray(incrementItems.employmentId, [...byEmployment.keys()]),
          ),
        )
        .orderBy(incrementItems.createdAt)
    : [];
  // A person's percentage is pay data: it is shown with the pay permission, inside its scope, and
  // to the one who typed it. Everyone else reads totals by department.
  const payScope = new Set(
    hasPermission(s.actor, p['compensation.pay.read'])
      ? (await employmentFactsList(s, today, p['compensation.pay.read'])).map((f) => f.employmentId)
      : [],
  );
  const shown = rows.filter((r) => payScope.has(r.employmentId) || r.createdBy === s.actor.userId);
  const approvals = await approvalIdsFor(
    s,
    INCREMENT_ITEM,
    shown.map((r) => r.id),
  );
  return {
    units: shown.length === rows.length ? [] : await unitTotals(s, rows),
    cycle,
    canManage: hasPermission(s.actor, p['compensation.increment.manage']),
    canPropose: hasPermission(s.actor, p['compensation.increment.propose']),
    items: shown.map((r) => {
      const f = byEmployment.get(r.employmentId)!;
      return {
        id: r.id,
        employmentId: r.employmentId,
        personId: r.personId,
        personName: f.personName,
        employeeCode: f.employeeCode,
        title: f.title,
        gradeCode: f.gradeCode,
        basisPoints: r.basisPoints,
        status: r.status,
        note: r.note,
        outOfBand: r.outOfBand,
        exceptionNote: r.exceptionNote,
        proposedBy: r.createdBy,
        approvalRequestId: approvals.get(r.id) ?? null,
        revisionId: r.revisionId,
        amount: maskSensitive('salary', null),
      };
    }),
  };
}

export interface EligiblePerson {
  employmentId: string;
  personName: string;
  employeeCode: string | null;
  title: string;
  gradeCode: string;
}

/** People the caller may propose for in a cycle: in scope, with pay in force, not already proposed. */
export async function eligibleForCycle(
  s: ScopedSession,
  cycleId: string,
): Promise<EligiblePerson[]> {
  requirePermission(s, p['compensation.increment.propose']);
  const [cycle] = await s.tx
    .select()
    .from(incrementCycles)
    .where(and(eq(incrementCycles.orgId, s.actor.orgId), eq(incrementCycles.id, cycleId)));
  if (!cycle) throw new NotFoundError();
  const facts = await employmentFactsList(
    s,
    cycle.effectiveFrom,
    p['compensation.increment.propose'],
  );
  const taken = new Set(
    (
      await s.tx
        .select({ employmentId: incrementItems.employmentId })
        .from(incrementItems)
        .where(
          and(
            eq(incrementItems.cycleId, cycleId),
            inArray(incrementItems.status, ['pending', 'applied']),
          ),
        )
    ).map((r) => r.employmentId),
  );
  const me = await ownPersonId(s);
  const out: EligiblePerson[] = [];
  for (const f of facts) {
    if (taken.has(f.employmentId) || f.personId === me) continue;
    out.push({
      employmentId: f.employmentId,
      personName: f.personName,
      employeeCode: f.employeeCode,
      title: f.title,
      gradeCode: f.gradeCode,
    });
  }
  return out;
}

/** A manager proposes a rise for one person of their scope; it waits for HR in the approval engine. */
export async function proposeIncrement(
  s: ScopedSession,
  cycleId: string,
  employmentId: string,
  raw: z.input<typeof incrementInput>,
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, p['compensation.increment.propose']);
  const parsed = incrementInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.increments.invalid');
  const [cycle] = await s.tx
    .select()
    .from(incrementCycles)
    .where(and(eq(incrementCycles.orgId, s.actor.orgId), eq(incrementCycles.id, cycleId)));
  if (!cycle) throw new NotFoundError();
  if (cycle.status !== 'open') throw new ConflictError('errors.increments.closed');
  const facts = await employmentFacts(
    s,
    employmentId,
    cycle.effectiveFrom,
    p['compensation.increment.propose'],
  );
  if ((await ownPersonId(s)) === facts.personId) throw new ConflictError('errors.increments.own');
  assertEmployedOn(facts, cycle.effectiveFrom);
  await assertPayLineFree(s, employmentId, cycle.effectiveFrom);
  const current = await assignmentInForce(s, employmentId, cycle.effectiveFrom);
  if (!current) throw new ValidationError('errors.revisions.noCurrentPay');
  const [open] = await s.tx
    .select({ id: incrementItems.id })
    .from(incrementItems)
    .where(
      and(
        eq(incrementItems.cycleId, cycleId),
        eq(incrementItems.employmentId, employmentId),
        inArray(incrementItems.status, ['pending', 'applied']),
      ),
    );
  if (open) throw new ConflictError('errors.increments.alreadyProposed');
  const now = await annualPayOf(s, current);
  // Whole basis points of the annual pay; the division drops less than one paisa.
  const proposed = (now * BigInt(10000 + parsed.data.basisPoints)) / 10000n;
  if (proposed <= 0n) throw new ValidationError('errors.increments.invalid');
  const band = salaryBand(await policyBook(s), facts.gradeCode, cycle.effectiveFrom);
  const outOfBand = band ? bandPosition(band, proposed).state !== 'within' : false;
  const exceptionNote = outOfBand ? (parsed.data.exceptionNote ?? '').trim() : '';
  if (outOfBand && exceptionNote.length < 5)
    throw new ValidationError('errors.increments.needsException');
  const [row] = await s.tx
    .insert(incrementItems)
    .values({
      orgId: s.actor.orgId,
      cycleId,
      employmentId,
      personId: facts.personId,
      legalEntityId: facts.legalEntityId,
      departmentId: facts.departmentId,
      basisPoints: parsed.data.basisPoints,
      baseAnnualEnc: await seal(s, now),
      proposedAnnualEnc: await seal(s, proposed),
      increaseEnc: await seal(s, proposed - now),
      note: parsed.data.note ?? null,
      outOfBand,
      exceptionNote: outOfBand ? exceptionNote : null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: incrementItems.id });
  await s.audit({
    action: 'compensation.increment.propose',
    entityType: AUDIT.item,
    entityId: employmentId,
    // The percentage is pay data: the record holds it, the audit trail does not.
    metadata: { recordId: row!.id, cycleId },
  });
  const approval = await submitChange(s, {
    entityType: INCREMENT_ITEM,
    entityId: row!.id,
    verb: 'Increment',
    name: facts.personName,
    facts: { ...personFacts(facts), outOfBand: outOfBand ? 'yes' : 'no' },
  });
  return { id: row!.id, approvalRequestId: approval.id };
}

/** Approves or rejects many proposals at once: all of them or none (the first refusal stops it). */
export async function decideIncrements(
  s: ScopedSession,
  input: {
    cycleId: string;
    itemIds: string[];
    decision: 'approve' | 'reject';
    comment?: string | undefined;
  },
): Promise<{ decided: number }> {
  requirePermission(s, p['compensation.increment.manage']);
  const ids = [...new Set(input.itemIds)];
  if (ids.length === 0 || ids.length > 500) throw new ValidationError('errors.increments.invalid');
  const items = await s.tx
    .select()
    .from(incrementItems)
    .where(
      and(
        eq(incrementItems.orgId, s.actor.orgId),
        eq(incrementItems.cycleId, input.cycleId),
        inArray(incrementItems.id, ids),
      ),
    );
  if (items.length !== ids.length) throw new NotFoundError();
  if (items.some((i) => i.status !== 'pending'))
    throw new ConflictError('errors.increments.notPending');
  // Pay outside its band is looked at by itself, never swept through with others.
  if (input.decision === 'approve' && items.length > 1 && items.some((i) => i.outOfBand))
    throw new ConflictError('errors.increments.outOfBandOneByOne');
  const requests = await approvalIdsFor(s, INCREMENT_ITEM, ids);
  // Oldest proposals first so the budget is spent in the order they were made.
  for (const item of [...items].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const requestId = requests.get(item.id);
    if (!requestId) throw new NotFoundError();
    const decision = { comment: input.comment ?? '' };
    if (input.decision === 'approve') await approveRequest(s, requestId, decision);
    else await rejectRequest(s, requestId, decision);
  }
  return { decided: ids.length };
}

// ----------------------------------------------------------------------------- approval outcomes

async function lockItem(context: ApprovalOutcomeContext) {
  const { trusted, request } = context;
  const [item] = await trusted.tx
    .select()
    .from(incrementItems)
    .where(and(eq(incrementItems.orgId, request.orgId), eq(incrementItems.id, request.entityId)))
    .for('update');
  if (!item || item.status !== 'pending') throw new ConflictError('errors.increments.notPending');
  return item;
}

export async function onIncrementApproved(context: ApprovalOutcomeContext): Promise<void> {
  const { session, trusted, request } = context;
  const item = await lockItem(context);
  const [cycle] = await trusted.tx
    .select()
    .from(incrementCycles)
    .where(eq(incrementCycles.id, item.cycleId))
    .for('update');
  if (!cycle || cycle.status !== 'open') throw new ConflictError('errors.increments.closed');
  const today = await orgToday(trusted.tx, request.orgId);
  await assertTaxYearOpen(trusted, cycle.effectiveFrom, today);

  // The budget: what applied proposals added, and this one, may not pass it.
  const applied = await trusted.tx
    .select({ increaseEnc: incrementItems.increaseEnc })
    .from(incrementItems)
    .where(and(eq(incrementItems.cycleId, cycle.id), eq(incrementItems.status, 'applied')));
  let used = 0n;
  for (const a of applied) used += await unseal(trusted, a.increaseEnc);
  const previous = await assignmentInForce(trusted, item.employmentId, cycle.effectiveFrom);
  if (!previous) throw new ConflictError('errors.revisions.noCurrentPay');
  // The percentage was worked on a figure. If pay has changed since (a promotion, a revision, an
  // earlier cycle), applying the proposed figure could cut pay: it is proposed again instead.
  const inForce = await annualPayOf(trusted, previous);
  if (inForce !== (await unseal(trusted, item.baseAnnualEnc)))
    throw new ConflictError('errors.increments.payChanged');
  const annual = await unseal(trusted, item.proposedAnnualEnc);
  // The budget is charged what pay really rises by.
  const rise = annual - inForce;
  if (used + rise > cycle.budgetPaise) throw new ConflictError('errors.increments.overBudget');
  const [prevVersion] = await trusted.tx
    .select()
    .from(salaryStructureVersions)
    .where(eq(salaryStructureVersions.id, previous.structureVersionId));
  const version =
    (prevVersion
      ? await versionInForce(trusted, prevVersion.structureId, cycle.effectiveFrom)
      : null) ?? prevVersion;
  if (!version) throw new ConflictError('errors.compensation.noApprovedVersion');
  const facts = await employmentFacts(
    trusted,
    item.employmentId,
    cycle.effectiveFrom,
    p['compensation.increment.read'],
  );
  // The same checks as any new pay, against how things stand now (they may have left meanwhile).
  assertEmployedOn(facts, cycle.effectiveFrom);
  await assertPayLineFree(trusted, item.employmentId, cycle.effectiveFrom);
  const book = await policyBook(trusted);
  const report = validateAtPay(book, {
    components: version.components,
    effectiveFrom: cycle.effectiveFrom,
    annualPaise: annual,
    gradeCode: facts.gradeCode,
    state: facts.stateCode,
  });
  if (!report.ok) throw new StructureInvalidError(report);
  const band = salaryBand(book, facts.gradeCode, cycle.effectiveFrom);
  const bandState = band ? bandPosition(band, annual).state : 'none';
  const outside = bandState === 'below' || bandState === 'above';
  // Judged in band when proposed, so it has had no reason and no second approval: propose again.
  if (outside && !item.outOfBand) throw new ConflictError('errors.increments.bandChanged');

  await closeCurrent(
    trusted.tx,
    'pay_assignments',
    'employment_id',
    item.employmentId,
    cycle.effectiveFrom,
    session.actor.userId,
    item.orgId,
  );
  const sealedPay = await sealSensitive(getFieldCipher(), {
    orgId: item.orgId,
    kind: 'salary',
    purpose: PAY_PURPOSE,
    value: annual.toString(),
  });
  const [assignment] = await trusted.tx
    .insert(payAssignments)
    .values({
      orgId: item.orgId,
      employmentId: item.employmentId,
      structureVersionId: version.id,
      annualPayEnc: sealedPay.enc,
      effectiveFrom: cycle.effectiveFrom,
      reason: 'revision',
      note: `Increment cycle ${cycle.name}`,
      status: 'active',
      decidedAt: new Date(),
      createdBy: item.createdBy,
      updatedBy: session.actor.userId,
    })
    .returning({ id: payAssignments.id });
  const [revision] = await trusted.tx
    .insert(payRevisions)
    .values({
      orgId: item.orgId,
      employmentId: item.employmentId,
      personId: item.personId,
      legalEntityId: item.legalEntityId,
      departmentId: item.departmentId,
      assignmentId: assignment!.id,
      previousAssignmentId: previous.id,
      effectiveFrom: cycle.effectiveFrom,
      bandState,
      exceptionNote: outside ? item.exceptionNote : null,
      incrementItemId: item.id,
      letterStatus: 'queued',
      createdBy: item.createdBy,
      updatedBy: session.actor.userId,
    })
    .returning({ id: payRevisions.id });
  await trusted.tx
    .update(incrementItems)
    .set({
      status: 'applied',
      revisionId: revision!.id,
      decidedAt: new Date(),
      updatedBy: session.actor.userId,
    })
    .where(eq(incrementItems.id, item.id));
  await session.audit({
    action: 'compensation.increment.approve',
    entityType: AUDIT.item,
    entityId: item.employmentId,
    metadata: { recordId: item.id, revisionId: revision!.id, requestId: request.id },
  });
}

async function settleItem(
  context: ApprovalOutcomeContext,
  status: 'rejected' | 'withdrawn',
): Promise<void> {
  const { session, trusted, request } = context;
  const [row] = await trusted.tx
    .update(incrementItems)
    .set({ status, decidedAt: new Date(), updatedBy: session.actor.userId })
    .where(
      and(
        eq(incrementItems.orgId, request.orgId),
        eq(incrementItems.id, request.entityId),
        eq(incrementItems.status, 'pending'),
      ),
    )
    .returning({ id: incrementItems.id, employmentId: incrementItems.employmentId });
  if (row)
    await session.audit({
      action: `compensation.increment.${status}`,
      entityType: AUDIT.item,
      entityId: row.employmentId,
      metadata: { recordId: row.id, requestId: request.id },
    });
}

export const onIncrementRejected = (c: ApprovalOutcomeContext) => settleItem(c, 'rejected');
export const onIncrementWithdrawn = (c: ApprovalOutcomeContext) => settleItem(c, 'withdrawn');
