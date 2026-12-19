import { z } from 'zod';
import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  assetClearanceLines,
  assetClearances,
  assetHoldings,
  assets,
  people,
  users,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  defineApprovalEntity,
  hasPermission,
  NotFoundError,
  rejectRequest,
  resubmitRequest,
  submitForApproval,
  ValidationError,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { refuseOwnDecision } from '@solarhr/module-people';
import { AUDIT, RECOVERY_ENTITY } from './constants';
import {
  clearancesResource,
  coversPerson,
  holdingsResource,
  myPersonId,
  orgToday,
  requireUser,
  seatOfPerson,
  trustedSession,
  type PersonSeat,
} from './context';
import { holdingViews, type HoldingView } from './handover';
import { assetsPermissions as p } from './permissions';
import { assetEvents, notifyQuietly } from './notify';
import { CLEARANCE_OUTCOMES, type ClearanceOutcome } from './pure/constants';
import { recoveryProblem } from './pure/recovery';
import { proposeRecovery } from './recovery-figure';
import { recordAssetEvent, stockScope } from './register';

/*
 * The assets side of an exit. Everything the person still holds is a line, marked returned,
 * returned damaged or not returned; the policy proposes what to recover; a change to the figure
 * needs a reason; a second person approves. Only then do the holdings close, and the amounts become
 * available to the final settlement through `assetRecoveriesFor`.
 */

type ClearanceRow = typeof assetClearances.$inferSelect;
type LineRow = typeof assetClearanceLines.$inferSelect;

const READERS = [
  p['assets.recovery.read'],
  p['assets.recovery.prepare'],
  p['assets.recovery.approve'],
];

/** The seat of a person whose clearance the actor may read; out of scope is "not found". */
async function readableSeat(s: ScopedSession, personId: string): Promise<PersonSeat> {
  const held = READERS.filter((permission) => hasPermission(s.actor, permission));
  if (held.length === 0) throw new AccessDeniedError();
  const seat = await seatOfPerson(s, personId, await orgToday(s.tx, s.actor.orgId));
  for (const permission of held) if (await coversPerson(s, permission, seat)) return seat;
  throw new NotFoundError();
}

/** Every item and access a person still holds. For the offboarding checklist. */
export async function outstandingAssets(
  s: ScopedSession,
  input: { personId: string },
): Promise<HoldingView[]> {
  const mine = (await myPersonId(s)) === input.personId;
  if (!mine) {
    const readers = [...READERS, p['assets.register.read']].filter((x) =>
      hasPermission(s.actor, x),
    );
    if (readers.length === 0) throw new AccessDeniedError();
    const seat = await seatOfPerson(s, input.personId, await orgToday(s.tx, s.actor.orgId));
    let covered = false;
    for (const permission of readers)
      covered ||= await s.allows(holdingsResource, permission, {
        orgId: s.actor.orgId,
        ...seat,
      });
    if (!covered) throw new NotFoundError();
  }
  return holdingViews(
    trustedSession(s),
    and(eq(assetHoldings.personId, input.personId), eq(assetHoldings.outcome, 'held')),
  );
}

export interface AssetRecovery {
  clearanceId: string;
  lineId: string;
  holdingId: string;
  description: string;
  outcome: ClearanceOutcome;
  /** What to recover, in paise. */
  amountPaise: bigint;
  computedPaise: bigint;
  adjustReason: string | null;
  clearanceDate: string;
  approvedBy: string | null;
  approvedAt: Date | null;
}

/** Approved recoveries of a person, for the final settlement to pick up. */
export async function assetRecoveriesFor(
  s: ScopedSession,
  input: { personId: string },
): Promise<AssetRecovery[]> {
  await readableSeat(s, input.personId);
  const rows = await s.tx
    .select({ line: assetClearanceLines, clearance: assetClearances })
    .from(assetClearanceLines)
    .innerJoin(assetClearances, eq(assetClearances.id, assetClearanceLines.clearanceId))
    .where(
      and(
        eq(assetClearances.orgId, s.actor.orgId),
        eq(assetClearances.personId, input.personId),
        eq(assetClearances.status, 'approved'),
        sql`${assetClearanceLines.finalPaise} > 0`,
      ),
    )
    .orderBy(asc(assetClearances.decidedAt), asc(assetClearanceLines.description));
  return rows.map(({ line, clearance }) => ({
    clearanceId: clearance.id,
    lineId: line.id,
    holdingId: line.holdingId,
    description: line.description,
    outcome: line.outcome as ClearanceOutcome,
    amountPaise: line.finalPaise,
    computedPaise: line.computedPaise,
    adjustReason: line.adjustReason,
    clearanceDate: clearance.clearanceDate,
    approvedBy: clearance.decidedBy,
    approvedAt: clearance.decidedAt,
  }));
}

async function requirePreparer(
  s: ScopedSession,
  personId: string,
): Promise<{ seat: PersonSeat; userId: string }> {
  const userId = requireUser(s);
  if (!hasPermission(s.actor, p['assets.recovery.prepare'])) throw new AccessDeniedError();
  const seat = await seatOfPerson(s, personId, await orgToday(s.tx, s.actor.orgId));
  if (!(await coversPerson(s, p['assets.recovery.prepare'], seat))) throw new NotFoundError();
  if (seat.userId === userId) throw new ConflictError('errors.assets.ownItems');
  return { seat, userId };
}

/** A draft lists exactly what is held now: lines are added and dropped to match. */
async function syncLines(s: ScopedSession, clearance: ClearanceRow): Promise<void> {
  const held = await holdingViews(
    s,
    and(eq(assetHoldings.personId, clearance.personId), eq(assetHoldings.outcome, 'held')),
  );
  const existing = await s.tx
    .select({ id: assetClearanceLines.id, holdingId: assetClearanceLines.holdingId })
    .from(assetClearanceLines)
    .where(eq(assetClearanceLines.clearanceId, clearance.id));
  const now = new Set(held.map((h) => h.id));
  const gone = existing.filter((e) => !now.has(e.holdingId)).map((e) => e.id);
  if (gone.length > 0)
    await s.tx.delete(assetClearanceLines).where(inArray(assetClearanceLines.id, gone));
  const have = new Set(existing.map((e) => e.holdingId));
  const missing = held.filter((h) => !have.has(h.id));
  if (missing.length === 0) return;
  await s.tx.insert(assetClearanceLines).values(
    missing.map((h) => ({
      orgId: s.actor.orgId,
      clearanceId: clearance.id,
      holdingId: h.id,
      description: h.description,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })),
  );
}

/**
 * The last day of an earlier employment whose things are still held: the latest exit before today on
 * or before which something still held was handed over. After a rehire the present employment has no
 * exit, and what is being cleared is that one's. Null when everything held was issued since. A seat
 * period closed by a move is no exit.
 */
async function earlierExitOfHeld(
  s: ScopedSession,
  personId: string,
  today: string,
): Promise<string | null> {
  const result = await trustedSession(s).tx.execute<{ exit_date: string | null }>(sql`
    select max(x.exit_date)::text as exit_date
      from (select coalesce(ed.exit_date, e.end_date) as exit_date
              from employments e
              left join employment_details ed on ed.employment_id = e.id and ed.org_id = e.org_id
             where e.org_id = ${s.actor.orgId}::uuid and e.person_id = ${personId}::uuid
               and e.continued_by_employment_id is null) x
     where x.exit_date < ${today}::date
       and exists (select 1 from asset_holdings h
                    where h.org_id = ${s.actor.orgId}::uuid and h.person_id = ${personId}::uuid
                      and h.outcome = 'held' and h.issued_on <= x.exit_date)`);
  return result.rows[0]?.exit_date ?? null;
}

export async function openClearance(
  s: ScopedSession,
  input: { personId: string; clearanceDate?: string | undefined },
): Promise<{ id: string }> {
  const { seat, userId } = await requirePreparer(s, input.personId);
  const today = await orgToday(s.tx, s.actor.orgId);
  const clearanceDate =
    input.clearanceDate ??
    seat.exitDate ??
    (await earlierExitOfHeld(s, input.personId, today)) ??
    today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clearanceDate))
    throw new ValidationError('errors.assets.invalid');
  const [open] = await s.tx
    .select()
    .from(assetClearances)
    .where(
      and(
        eq(assetClearances.orgId, s.actor.orgId),
        eq(assetClearances.personId, input.personId),
        inArray(assetClearances.status, ['draft', 'pending']),
      ),
    );
  if (open) {
    if (open.status === 'draft') await syncLines(s, open);
    return { id: open.id };
  }
  const held = await outstandingAssets(s, { personId: input.personId });
  if (held.length === 0) throw new ConflictError('errors.assets.nothingHeld');
  const [row] = await s.tx
    .insert(assetClearances)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      clearanceDate,
      legalEntityId: seat.legalEntityId,
      departmentId: seat.departmentId,
      createdBy: userId,
      updatedBy: userId,
    })
    .returning();
  await syncLines(s, row!);
  await s.audit({
    action: 'assets.clearance.open',
    entityType: AUDIT.clearance,
    entityId: row!.id,
    after: { personId: input.personId, clearanceDate, status: 'draft' },
  });
  return { id: row!.id };
}

async function draftOf(s: ScopedSession, clearanceId: string): Promise<ClearanceRow> {
  const [row] = await s.tx
    .select()
    .from(assetClearances)
    .where(and(eq(assetClearances.orgId, s.actor.orgId), eq(assetClearances.id, clearanceId)))
    .for('update');
  if (!row) throw new NotFoundError();
  await requirePreparer(s, row.personId);
  if (row.status !== 'draft') throw new ConflictError('errors.assets.notDraft');
  return row;
}

export const lineInput = z.object({
  lineId: z.uuid(),
  outcome: z.enum(CLEARANCE_OUTCOMES),
  note: z.string().trim().max(300).nullish(),
  /** Digits of paise; absent = take the policy's figure. */
  finalPaise: z
    .string()
    .regex(/^\d{1,14}$/)
    .nullish(),
  adjustReason: z.string().trim().max(300).nullish(),
});

export async function setClearanceLine(
  s: ScopedSession,
  raw: z.input<typeof lineInput>,
): Promise<{ computedPaise: bigint; finalPaise: bigint }> {
  const parsed = lineInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const input = parsed.data;
  const [line] = await s.tx
    .select()
    .from(assetClearanceLines)
    .where(
      and(eq(assetClearanceLines.orgId, s.actor.orgId), eq(assetClearanceLines.id, input.lineId)),
    );
  if (!line) throw new NotFoundError();
  const clearance = await draftOf(s, line.clearanceId);
  const { computed, valuePaise, basis } = await proposeRecovery(s, {
    holdingId: line.holdingId,
    asOf: clearance.clearanceDate,
    outcome: input.outcome,
  });
  const final = input.finalPaise == null ? computed : BigInt(input.finalPaise);
  const reason = input.adjustReason?.trim() ?? '';
  const problem = recoveryProblem({
    finalPaise: final,
    computedPaise: computed,
    valuePaise,
    reason,
    mayExceed: hasPermission(s.actor, p['assets.recovery.approve']),
  });
  if (problem) throw new ValidationError(`errors.assets.${problem}`);
  await s.tx
    .update(assetClearanceLines)
    .set({
      outcome: input.outcome,
      note: input.note ?? null,
      computedPaise: computed,
      finalPaise: final,
      adjustReason: final === computed ? null : reason,
      basis,
      updatedBy: s.actor.userId,
    })
    .where(eq(assetClearanceLines.id, line.id));
  await s.audit({
    action: 'assets.clearance.line',
    entityType: AUDIT.clearance,
    entityId: clearance.id,
    before: { outcome: line.outcome, finalPaise: line.finalPaise.toString() },
    after: { outcome: input.outcome, finalPaise: final.toString(), adjusted: final !== computed },
    metadata: { lineId: line.id },
  });
  return { computedPaise: computed, finalPaise: final };
}

/** Moves the date the values are worked out as of; marked lines are worked out again. */
export async function setClearanceDate(
  s: ScopedSession,
  input: { clearanceId: string; clearanceDate: string },
): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.clearanceDate))
    throw new ValidationError('errors.assets.invalid');
  const row = await draftOf(s, input.clearanceId);
  await s.tx
    .update(assetClearances)
    .set({ clearanceDate: input.clearanceDate, updatedBy: s.actor.userId })
    .where(eq(assetClearances.id, row.id));
  const lines = await s.tx
    .select()
    .from(assetClearanceLines)
    .where(eq(assetClearanceLines.clearanceId, row.id));
  for (const line of lines) {
    if (line.outcome === 'pending') continue;
    const { computed, basis } = await proposeRecovery(s, {
      holdingId: line.holdingId,
      asOf: input.clearanceDate,
      outcome: line.outcome as ClearanceOutcome,
    });
    // A figure changed by hand stays as it was typed.
    const adjusted = line.adjustReason !== null && line.finalPaise !== computed;
    await s.tx
      .update(assetClearanceLines)
      .set({
        computedPaise: computed,
        finalPaise: adjusted ? line.finalPaise : computed,
        adjustReason: adjusted ? line.adjustReason : null,
        basis,
      })
      .where(eq(assetClearanceLines.id, line.id));
  }
  await s.audit({
    action: 'assets.clearance.date',
    entityType: AUDIT.clearance,
    entityId: row.id,
    before: { clearanceDate: row.clearanceDate },
    after: { clearanceDate: input.clearanceDate },
  });
}

export async function submitClearance(
  s: ScopedSession,
  clearanceId: string,
): Promise<{ approvalRequestId: string }> {
  const row = await draftOf(s, clearanceId);
  const userId = requireUser(s);
  await syncLines(s, row);
  const lines = await s.tx
    .select()
    .from(assetClearanceLines)
    .where(eq(assetClearanceLines.clearanceId, row.id));
  if (lines.some((l) => l.outcome === 'pending'))
    throw new ValidationError('errors.assets.markAll');
  const total = lines.reduce((sum, l) => sum + l.finalPaise, 0n);
  await s.tx
    .update(assetClearances)
    .set({
      status: 'pending',
      totalPaise: total,
      returnedReason: null,
      submittedBy: userId,
      submittedAt: new Date(),
      updatedBy: userId,
    })
    .where(eq(assetClearances.id, row.id));
  await s.audit({
    action: 'assets.clearance.submit',
    entityType: AUDIT.clearance,
    entityId: row.id,
    before: { status: 'draft' },
    after: { status: 'pending', totalPaise: total.toString() },
  });
  const [person] = await s.tx
    .select({ name: people.fullName })
    .from(people)
    .where(eq(people.id, row.personId));
  const title = `Asset clearance: ${person!.name}`.slice(0, 200);
  const facts = {
    ...(row.departmentId ? { departmentId: row.departmentId } : {}),
    ...(row.legalEntityId ? { legalEntityId: row.legalEntityId } : {}),
    subjectId: row.personId,
  };
  const [sentBack] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, RECOVERY_ENTITY),
        eq(approvalRequests.entityId, row.id),
        eq(approvalRequests.status, 'sent_back'),
      ),
    );
  const approval = sentBack
    ? await resubmitRequest(s, sentBack.id, { facts, title })
    : await submitForApproval(s, {
        entityType: RECOVERY_ENTITY,
        entityId: row.id,
        makerId: userId,
        title,
        facts,
      });
  return { approvalRequestId: approval.id };
}

export async function cancelClearance(s: ScopedSession, clearanceId: string): Promise<void> {
  const row = await draftOf(s, clearanceId);
  await s.tx
    .update(assetClearances)
    .set({ status: 'cancelled', updatedBy: s.actor.userId })
    .where(eq(assetClearances.id, row.id));
  await s.audit({
    action: 'assets.clearance.cancel',
    entityType: AUDIT.clearance,
    entityId: row.id,
    before: { status: 'draft' },
    after: { status: 'cancelled' },
  });
}

const ASSET_AFTER = {
  returned: 'in_stock',
  returned_damaged: 'under_repair',
  not_returned: 'lost',
} as const;

async function applyClearance(trusted: ScopedSession, clearanceId: string, by: string | null) {
  const [clearance] = await trusted.tx
    .select()
    .from(assetClearances)
    .where(eq(assetClearances.id, clearanceId))
    .for('update');
  if (!clearance || clearance.status !== 'pending')
    throw new ConflictError('errors.assets.notPending');
  const lines = await trusted.tx
    .select()
    .from(assetClearanceLines)
    .where(eq(assetClearanceLines.clearanceId, clearance.id));
  const today = await orgToday(trusted.tx, trusted.actor.orgId);
  // Never approved as it stands: the request stays open until it is rejected or sent back.
  if (await heldDiffersFrom(trusted, clearance))
    throw new ConflictError('errors.assets.changedSince');
  for (const line of lines as LineRow[]) {
    const outcome = line.outcome as ClearanceOutcome;
    const [holding] = await trusted.tx
      .select()
      .from(assetHoldings)
      .where(eq(assetHoldings.id, line.holdingId))
      .for('update');
    if (!holding) throw new NotFoundError();
    const on = today < holding.issuedOn ? holding.issuedOn : today;
    await trusted.tx
      .update(assetHoldings)
      .set({
        outcome,
        returnedOn: on,
        returnCondition: outcome === 'returned_damaged' ? 'damaged' : null,
        returnNote: line.note,
        clearanceId: clearance.id,
        updatedBy: by,
      })
      .where(eq(assetHoldings.id, holding.id));
    if (holding.assetId) {
      await trusted.tx
        .update(assets)
        .set({
          status: ASSET_AFTER[outcome],
          custodianPersonId: null,
          ...(await stockScope(trusted, holding.assetId)),
          updatedBy: by,
        })
        .where(eq(assets.id, holding.assetId));
      await recordAssetEvent(trusted, {
        assetId: holding.assetId,
        kind: outcome === 'not_returned' ? 'not_returned' : 'returned',
        onDate: on,
        personId: holding.personId,
        detail: { clearanceId: clearance.id, outcome },
      });
    }
  }
  await trusted.tx
    .update(assetClearances)
    .set({ status: 'approved', decidedBy: by, decidedAt: new Date() })
    .where(eq(assetClearances.id, clearance.id));
  await trusted.audit({
    action: 'assets.clearance.approve',
    entityType: AUDIT.clearance,
    entityId: clearance.id,
    before: { status: 'pending' },
    after: { status: 'approved', totalPaise: clearance.totalPaise.toString() },
    metadata: { proposedBy: clearance.submittedBy, approvedBy: by },
  });
}

/** Whether what the person holds is no longer what the clearance lists. */
async function heldDiffersFrom(s: ScopedSession, clearance: ClearanceRow): Promise<boolean> {
  const held = await s.tx
    .select({ id: assetHoldings.id })
    .from(assetHoldings)
    .where(and(eq(assetHoldings.personId, clearance.personId), eq(assetHoldings.outcome, 'held')));
  const lines = await s.tx
    .select({ holdingId: assetClearanceLines.holdingId })
    .from(assetClearanceLines)
    .where(eq(assetClearanceLines.clearanceId, clearance.id));
  const listed = new Set(lines.map((line) => line.holdingId));
  return held.length !== listed.size || held.some((h) => !listed.has(h.id));
}

/**
 * A rejected or sent-back clearance is the preparer's draft again. When what is held had changed,
 * the draft is brought up to date, says why, and the preparer is told.
 */
async function backToDraft(trusted: ScopedSession, clearanceId: string) {
  const [clearance] = await trusted.tx
    .select()
    .from(assetClearances)
    .where(and(eq(assetClearances.id, clearanceId), eq(assetClearances.status, 'pending')))
    .for('update');
  if (!clearance) return;
  const changed = await heldDiffersFrom(trusted, clearance);
  await trusted.tx
    .update(assetClearances)
    .set({ status: 'draft', returnedReason: changed ? 'items_changed' : null })
    .where(eq(assetClearances.id, clearance.id));
  if (!changed) return;
  await syncLines(trusted, clearance);
  await trusted.audit({
    action: 'assets.clearance.returned_for_changes',
    entityType: AUDIT.clearance,
    entityId: clearance.id,
    before: { status: 'pending' },
    after: { status: 'draft', reason: 'items_changed' },
  });
  const [person] = await trusted.tx
    .select({ name: people.fullName })
    .from(people)
    .where(eq(people.id, clearance.personId));
  await notifyQuietly(
    trusted,
    assetEvents.clearanceReturned,
    [clearance.submittedBy],
    { personName: person?.name ?? '' },
    `/staff/assets/clearance/${clearance.personId}`,
  );
}

/** What the approval history says when a clearance is rejected because the holdings changed. */
export const CHANGED_HOLDINGS_COMMENT =
  'What is held changed after this was sent. Check the lines and send it again.';

/**
 * The approver's "approve" on a clearance. If what is held has changed since it was sent, the
 * request is rejected through the engine instead, with that reason, so the history, the notices and
 * the record all say the same; the next submission is a new request.
 */
export async function approveClearance(
  s: ScopedSession,
  clearanceId: string,
): Promise<{ outcome: 'approved' | 'returned' }> {
  // Rights first, and a clearance outside them answers like one that does not exist.
  if (!hasPermission(s.actor, p['assets.recovery.approve'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const [clearance] = await t.tx
    .select()
    .from(assetClearances)
    .where(and(eq(assetClearances.orgId, s.actor.orgId), eq(assetClearances.id, clearanceId)))
    .for('update');
  if (!clearance) throw new NotFoundError();
  await readableSeat(s, clearance.personId);
  const [request] = await t.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, RECOVERY_ENTITY),
        eq(approvalRequests.entityId, clearanceId),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  if (!request) throw new ConflictError('errors.assets.notPending');
  // The engine decides who may do either.
  if (await heldDiffersFrom(t, clearance)) {
    await rejectRequest(s, request.id, { comment: CHANGED_HOLDINGS_COMMENT });
    return { outcome: 'returned' };
  }
  await approveRequest(s, request.id);
  return { outcome: 'approved' };
}

/** The person a recovery is from takes no decision on it. */
async function refuseSubject(context: ApprovalOutcomeContext): Promise<void> {
  const [row] = await context.trusted.tx
    .select({ personId: assetClearances.personId })
    .from(assetClearances)
    .where(eq(assetClearances.id, context.request.entityId));
  if (row) await refuseOwnDecision(context, row.personId, 'errors.assets.ownDecision');
}

export function registerRecoveryApproval(): void {
  defineApprovalEntity({
    entityType: RECOVERY_ENTITY,
    subject: 'person',
    readPermission: p['assets.recovery.read'],
    onApproved: async (context) => {
      const { trusted, request, session } = context;
      if (!hasPermission(session.actor, p['assets.recovery.approve']))
        throw new AccessDeniedError();
      await refuseSubject(context);
      await applyClearance(trusted, request.entityId, session.actor.userId);
    },
    onRejected: async (context) => {
      await refuseSubject(context);
      await backToDraft(context.trusted, context.request.entityId);
    },
    onSentBack: async (context) => {
      await refuseSubject(context);
      await backToDraft(context.trusted, context.request.entityId);
    },
    onWithdrawn: ({ trusted, request }) => backToDraft(trusted, request.entityId),
  });
}

export interface ClearanceLineView {
  id: string;
  holdingId: string;
  description: string;
  family: HoldingView['family'];
  issuedOn: string;
  outcome: 'pending' | ClearanceOutcome;
  note: string | null;
  computedPaise: string;
  finalPaise: string;
  adjustReason: string | null;
  basis: Record<string, string>;
}

export interface ClearanceView {
  today: string;
  person: {
    personId: string;
    name: string;
    title: string | null;
    department: string | null;
    employeeCode: string | null;
    exitDate: string | null;
  };
  outstanding: HoldingView[];
  /** The draft or pending clearance, else the latest approved one. */
  clearance: {
    id: string;
    status: 'draft' | 'pending' | 'approved';
    clearanceDate: string;
    totalPaise: string;
    preparedBy: string | null;
    approvedBy: string | null;
    approvalRequestId: string | null;
    /** Set on a draft an approval put back because what is held had changed. */
    returnedReason: string | null;
    lines: ClearanceLineView[];
  } | null;
  can: {
    prepare: boolean;
    approve: boolean;
    /** Record something they had and nobody recorded: after they left, with no clearance in progress. */
    recordMissing: boolean;
  };
}

/** The per-person exit clearance view of assets. */
export async function clearanceView(s: ScopedSession, personId: string): Promise<ClearanceView> {
  const seat = await readableSeat(s, personId);
  const today = await orgToday(s.tx, s.actor.orgId);
  const t = trustedSession(s);
  const all = await t.tx
    .select()
    .from(assetClearances)
    .where(
      and(
        eq(assetClearances.orgId, s.actor.orgId),
        eq(assetClearances.personId, personId),
        inArray(assetClearances.status, ['draft', 'pending', 'approved']),
      ),
    )
    .orderBy(desc(assetClearances.createdAt));
  const current = all.find((c) => c.status !== 'approved') ?? all[0] ?? null;
  const outstanding = await holdingViews(
    t,
    and(eq(assetHoldings.personId, personId), eq(assetHoldings.outcome, 'held')),
  );
  let clearance: ClearanceView['clearance'] = null;
  if (current) {
    const lines = await t.tx
      .select({ line: assetClearanceLines, holding: assetHoldings })
      .from(assetClearanceLines)
      .innerJoin(assetHoldings, eq(assetHoldings.id, assetClearanceLines.holdingId))
      .where(eq(assetClearanceLines.clearanceId, current.id))
      .orderBy(asc(assetClearanceLines.description), asc(assetClearanceLines.id));
    const names = await t.tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        inArray(users.id, [
          current.submittedBy ?? current.createdBy!,
          current.decidedBy ?? current.createdBy!,
        ]),
      );
    const nameOf = (id: string | null) => names.find((n) => n.id === id)?.name ?? null;
    const [approval] = await t.tx
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, s.actor.orgId),
          eq(approvalRequests.entityType, RECOVERY_ENTITY),
          eq(approvalRequests.entityId, current.id),
        ),
      )
      .orderBy(desc(approvalRequests.createdAt))
      .limit(1);
    const total = lines.reduce((sum, l) => sum + l.line.finalPaise, 0n);
    clearance = {
      id: current.id,
      status: current.status as 'draft' | 'pending' | 'approved',
      clearanceDate: current.clearanceDate,
      totalPaise: total.toString(),
      preparedBy: nameOf(current.submittedBy ?? current.createdBy),
      approvedBy: nameOf(current.decidedBy),
      approvalRequestId: approval?.id ?? null,
      returnedReason: current.status === 'draft' ? current.returnedReason : null,
      lines: lines.map(({ line, holding }) => ({
        id: line.id,
        holdingId: line.holdingId,
        description: line.description,
        family: holding.family,
        issuedOn: holding.issuedOn,
        outcome: line.outcome as ClearanceLineView['outcome'],
        note: line.note,
        computedPaise: line.computedPaise.toString(),
        finalPaise: line.finalPaise.toString(),
        adjustReason: line.adjustReason,
        basis: line.basis,
      })),
    };
  }
  return {
    today,
    person: {
      personId,
      name: seat.fullName,
      title: seat.title,
      department: seat.departmentName,
      employeeCode: seat.employeeCode,
      exitDate: seat.exitDate,
    },
    outstanding,
    clearance,
    can: {
      prepare:
        hasPermission(s.actor, p['assets.recovery.prepare']) &&
        (await coversPerson(s, p['assets.recovery.prepare'], seat)) &&
        seat.userId !== s.actor.userId,
      approve:
        hasPermission(s.actor, p['assets.recovery.approve']) && seat.userId !== s.actor.userId,
      recordMissing:
        seat.exitDate !== null &&
        seat.exitDate < today &&
        (current === null || current.status === 'approved') &&
        hasPermission(s.actor, p['assets.register.manage']) &&
        (await coversPerson(s, p['assets.register.manage'], seat)) &&
        seat.userId !== s.actor.userId,
    },
  };
}

export interface ClearanceListRow {
  personId: string;
  name: string;
  department: string | null;
  exitDate: string | null;
  heldCount: number;
  status: 'none' | 'draft' | 'pending' | 'approved';
  totalPaise: string | null;
}

/** People leaving who still hold something, and every clearance in progress or done. */
export async function listClearances(s: ScopedSession): Promise<ClearanceListRow[]> {
  const scope = await s.where(clearancesResource, p['assets.recovery.read']);
  const rows = await s.tx
    .select()
    .from(assetClearances)
    .where(and(scope, inArray(assetClearances.status, ['draft', 'pending', 'approved'])))
    .orderBy(desc(assetClearances.createdAt));
  const leaving = await s.tx.execute<{ id: string }>(sql`
    select distinct h.person_id as id from asset_holdings h
      join employments e on e.person_id = h.person_id and e.org_id = h.org_id
      left join employment_details d on d.employment_id = e.id
     where h.org_id = ${s.actor.orgId}::uuid and h.outcome = 'held'
       and e.start_date = (select max(x.start_date) from employments x where x.person_id = e.person_id)
       and coalesce(d.exit_date, e.end_date) is not null`);
  const ids = [...new Set([...rows.map((r) => r.personId), ...leaving.rows.map((r) => r.id)])];
  const today = await orgToday(s.tx, s.actor.orgId);
  const out: ClearanceListRow[] = [];
  for (const personId of ids) {
    const seat = await seatOfPerson(s, personId, today);
    if (!(await coversPerson(s, p['assets.recovery.read'], seat))) continue;
    const held = await s.tx
      .select({ id: assetHoldings.id })
      .from(assetHoldings)
      .where(and(eq(assetHoldings.personId, personId), eq(assetHoldings.outcome, 'held')));
    const latest = rows.find((r) => r.personId === personId);
    out.push({
      personId,
      name: seat.fullName,
      department: seat.departmentName,
      exitDate: seat.exitDate,
      heldCount: held.length,
      status: (latest?.status as ClearanceListRow['status']) ?? 'none',
      totalPaise: latest && latest.status !== 'draft' ? latest.totalPaise.toString() : null,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Whose clearance a request is about: the approval screen knows only the record. */
export async function clearancePersonId(s: ScopedSession, clearanceId: string): Promise<string> {
  const [row] = await trustedSession(s)
    .tx.select({ personId: assetClearances.personId })
    .from(assetClearances)
    .where(and(eq(assetClearances.orgId, s.actor.orgId), eq(assetClearances.id, clearanceId)));
  if (!row) throw new NotFoundError();
  await readableSeat(s, row.personId);
  return row.personId;
}
