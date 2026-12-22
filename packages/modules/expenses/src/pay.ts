import { and, asc, eq, inArray, isNull } from '@solarhr/db/orm';
import { expenseClaims, expensePaymentBatches, expensePayments } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT, SEPARATE_MODES, type Route, type SeparateMode } from './constants';
import { now as clockNow } from './clock';
import { readableClaim, summariesOf, type ClaimRow, type ClaimSummary } from './claims';
import { tellClaimant } from './notify';
import { expensePermissions as p } from './permissions';
import { orgToday } from './person';
import { isDate, refuseActor } from './pure';
import { claimsResource } from './resources';
import { recordEvent } from './trail';

/*
 * Paying (EXP-10). An approved claim is paid with salary (the next regular payroll run carries it as
 * its own line and the claim is paid when that run is paid) or separately (a batch with date, mode
 * and reference, recorded per claim). Whoever pays is not the claimant and not the approver.
 */

/** Approved claims waiting to be paid, oldest first. */
export async function payableClaims(s: ScopedSession): Promise<ClaimSummary[]> {
  const scope = await s.where(claimsResource, p['expenses.claim.pay']);
  const rows = await s.tx
    .select()
    .from(expenseClaims)
    // A claim that settles a trip is paid or recovered by the trip's settlement, never from here.
    .where(and(scope, eq(expenseClaims.status, 'approved'), isNull(expenseClaims.tripId)))
    .orderBy(asc(expenseClaims.approvedAt), asc(expenseClaims.serial));
  return summariesOf(s, rows);
}

function assertPayer(s: ScopedSession, claim: ClaimRow): void {
  if (!hasPermission(s.actor, p['expenses.claim.pay']) || !s.actor.userId)
    throw new AccessDeniedError();
  const refused = refuseActor('pay', s.actor.userId, {
    claimantUserId: claim.claimantUserId,
    verifierId: claim.verifierId,
    approverId: claim.approverId,
    kind: claim.kind as 'regular' | 'emergency',
  });
  if (refused) throw new AccessDeniedError(refused);
}

/** Chooses how an approved claim is paid; with salary it waits for the next regular payroll run of its legal entity. */
export async function chooseRoute(
  s: ScopedSession,
  claimId: string,
  route: Route,
): Promise<ClaimRow> {
  const claim = await readableClaim(s, claimId, p['expenses.claim.pay'], true);
  assertPayer(s, claim);
  if (claim.status !== 'approved') throw new ConflictError('errors.expenses.notApproved');
  if (claim.tripId) throw new ConflictError('errors.expenses.tripClaim');
  if (claim.route === route) return claim;
  const [row] = await s.tx
    .update(expenseClaims)
    .set({ route, updatedBy: s.actor.userId })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({
    action: 'expenses.claim.route',
    entityType: AUDIT.claim,
    entityId: claim.id,
    after: { route },
  });
  await recordEvent(s, claim, { action: 'route_chosen', detail: { route } });
  return row!;
}

export interface SeparatePaymentInput {
  claimIds: string[];
  paidOn: string;
  mode: SeparateMode;
  reference: string;
}

/** Records a batch of claims paid outside payroll: one date, mode and reference; each claim gets its own payment row. */
export async function paySeparately(
  s: ScopedSession,
  input: SeparatePaymentInput,
  options: { now?: Date } = {},
): Promise<{ batchId: string; claims: number; totalPaise: string }> {
  if (!hasPermission(s.actor, p['expenses.claim.pay'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const today = await orgToday(s, at);
  const ids = [...new Set(input.claimIds)];
  if (ids.length === 0 || ids.length > 200) throw new ValidationError('errors.expenses.badBatch');
  if (!isDate(input.paidOn) || input.paidOn > today)
    throw new ValidationError('errors.expenses.badPaidOn');
  if (!SEPARATE_MODES.includes(input.mode)) throw new ValidationError('errors.expenses.badMode');
  const reference = input.reference.trim();
  if (reference.length < 3 || reference.length > 60)
    throw new ValidationError('errors.expenses.referenceLength');
  const scope = await s.where(claimsResource, p['expenses.claim.pay']);
  const claims = await s.tx
    .select()
    .from(expenseClaims)
    .where(and(scope, inArray(expenseClaims.id, ids)))
    .orderBy(asc(expenseClaims.serial))
    .for('update');
  if (claims.length !== ids.length) throw new NotFoundError();
  if (new Set(claims.map((c) => c.legalEntityId)).size !== 1) {
    throw new ValidationError('errors.expenses.oneEntityPerBatch');
  }
  for (const claim of claims) {
    assertPayer(s, claim);
    if (claim.status !== 'approved') throw new ConflictError('errors.expenses.notApproved');
    if (claim.tripId) throw new ConflictError('errors.expenses.tripClaim');
    if (claim.route === 'salary') throw new ConflictError('errors.expenses.routeSalary');
    if (claim.kind === 'regular' && claim.originalsRequired && !claim.originalsReceivedOn) {
      throw new ValidationError('errors.expenses.originalsNeeded');
    }
  }
  const total = claims.reduce((acc, c) => acc + (c.approvedPaise ?? 0n), 0n);
  const [batch] = await s.tx
    .insert(expensePaymentBatches)
    .values({
      orgId: s.actor.orgId,
      legalEntityId: claims[0]!.legalEntityId,
      paidOn: input.paidOn,
      mode: input.mode,
      reference,
      totalPaise: total,
      claimCount: claims.length,
      paidBy: s.actor.userId!,
    })
    .returning();
  for (const claim of claims) {
    const amount = claim.approvedPaise ?? 0n;
    await s.tx.insert(expensePayments).values({
      orgId: s.actor.orgId,
      claimId: claim.id,
      batchId: batch!.id,
      personId: claim.personId,
      legalEntityId: claim.legalEntityId,
      departmentId: claim.departmentId,
      route: 'separate',
      mode: input.mode,
      reference,
      paidOn: input.paidOn,
      amountPaise: amount,
      taxablePaise: claim.taxablePaise ?? 0n,
      nonTaxablePaise: claim.nonTaxablePaise ?? 0n,
      paidBy: s.actor.userId,
    });
    await s.tx
      .update(expenseClaims)
      .set({
        status: 'paid',
        route: 'separate',
        paidPaise: amount,
        paidOn: input.paidOn,
        paidMode: input.mode,
        paidReference: reference,
        payerId: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .where(eq(expenseClaims.id, claim.id));
    await s.audit({
      action: 'expenses.claim.pay',
      entityType: AUDIT.claim,
      entityId: claim.id,
      after: { route: 'separate', mode: input.mode, paid: amount.toString(), batchId: batch!.id },
    });
    await recordEvent(s, claim, {
      action: 'paid',
      toStatus: 'paid',
      detail: {
        route: 'separate',
        mode: input.mode,
        reference,
        paid: amount.toString(),
        paidOn: input.paidOn,
      },
    });
    await tellClaimant(s, claim, 'paid');
  }
  await s.audit({
    action: 'expenses.batch.create',
    entityType: AUDIT.payment,
    entityId: batch!.id,
    after: { claims: claims.length, total: total.toString(), mode: input.mode },
  });
  return { batchId: batch!.id, claims: claims.length, totalPaise: total.toString() };
}

/** Accounts mark the paper originals of a claim as received, with the date; the trail keeps the name. */
export async function recordOriginals(
  s: ScopedSession,
  claimId: string,
  input: { receivedOn: string },
): Promise<ClaimRow> {
  if (!hasPermission(s.actor, p['expenses.originals.record']) || !s.actor.userId)
    throw new AccessDeniedError();
  const claim = await readableClaim(s, claimId, p['expenses.originals.record'], true);
  if (!['submitted', 'verified', 'approved', 'paid'].includes(claim.status)) {
    throw new ConflictError('errors.expenses.notSubmitted');
  }
  if (claim.originalsReceivedOn) throw new ConflictError('errors.expenses.originalsAlready');
  const today = await orgToday(s);
  if (!isDate(input.receivedOn) || input.receivedOn > today) {
    throw new ValidationError('errors.expenses.badReceivedOn');
  }
  const [row] = await s.tx
    .update(expenseClaims)
    .set({
      originalsReceivedOn: input.receivedOn,
      originalsReceivedBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({
    action: 'expenses.claim.originals_received',
    entityType: AUDIT.claim,
    entityId: claim.id,
    after: { receivedOn: input.receivedOn },
  });
  await recordEvent(s, claim, {
    action: 'originals_received',
    detail: { receivedOn: input.receivedOn },
  });
  return row!;
}
