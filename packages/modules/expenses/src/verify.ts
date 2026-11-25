import { and, asc, eq, or, sql } from '@solarhr/db/orm';
import { expenseBills, expenseClaims } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { now as clockNow } from './clock';
import {
  readableClaim,
  startApproval,
  summariesOf,
  type ClaimRow,
  type ClaimSummary,
} from './claims';
import { expensePermissions as p } from './permissions';
import { orgToday } from './person';
import { policyBook, readLinePolicy } from './policy';
import { refuseActor, splitTaxable, type BillFlag } from './pure';
import { claimsResource } from './resources';
import { tellClaimant } from './notify';
import { recordEvent } from './trail';

/*
 * The verification desk (EXP-04). The verifier checks each bill against the claim, item by item, and
 * may accept it, reduce its amount or reject it with a reason; the claimant sees the difference.
 * Nobody verifies their own claim. An emergency claim is verified after it was approved (and maybe
 * paid), when its bills are in; it stays flagged until then.
 */

export type LineDecision = 'accept' | 'reduce' | 'reject';

function assertVerifier(s: ScopedSession, claim: ClaimRow): void {
  if (!hasPermission(s.actor, p['expenses.claim.verify']) || !s.actor.userId)
    throw new AccessDeniedError();
  const refused = refuseActor('verify', s.actor.userId, {
    claimantUserId: claim.claimantUserId,
    verifierId: claim.verifierId,
    approverId: claim.approverId,
    kind: claim.kind as 'regular' | 'emergency',
  });
  if (refused) throw new AccessDeniedError(refused);
}

function assertOpen(claim: ClaimRow): void {
  const regular = claim.kind === 'regular' && claim.status === 'submitted';
  const emergency =
    claim.kind === 'emergency' &&
    claim.billsPending &&
    ['submitted', 'approved', 'paid'].includes(claim.status);
  if (!regular && !emergency) throw new ConflictError('errors.expenses.notVerifiable');
}

/** Claims waiting to be verified: regular ones that were submitted, emergency ones with bills still to check. */
export async function verifyQueue(s: ScopedSession): Promise<ClaimSummary[]> {
  const scope = await s.where(claimsResource, p['expenses.claim.verify']);
  const rows = await s.tx
    .select()
    .from(expenseClaims)
    .where(
      and(
        scope,
        or(
          and(eq(expenseClaims.kind, 'regular'), eq(expenseClaims.status, 'submitted')),
          and(eq(expenseClaims.kind, 'emergency'), eq(expenseClaims.billsPending, true)),
        ),
        // Nobody sees their own claim at the desk.
        s.actor.userId
          ? sql`${expenseClaims.claimantUserId} is distinct from ${s.actor.userId}`
          : undefined,
      ),
    )
    .orderBy(asc(expenseClaims.submittedAt), asc(expenseClaims.serial));
  return summariesOf(s, rows);
}

export async function decideLine(
  s: ScopedSession,
  billId: string,
  input: {
    decision: LineDecision;
    amountPaise?: bigint | undefined;
    note?: string | null | undefined;
  },
): Promise<{ lineStatus: string; verifiedAmountPaise: string }> {
  const [bill] = await s.tx
    .select()
    .from(expenseBills)
    .where(and(eq(expenseBills.orgId, s.actor.orgId), eq(expenseBills.id, billId)))
    .for('update');
  if (!bill) throw new NotFoundError();
  const claim = await readableClaim(s, bill.claimId, p['expenses.claim.verify'], true);
  assertVerifier(s, claim);
  assertOpen(claim);
  const note = input.note?.trim() ?? '';
  let status: 'accepted' | 'reduced' | 'rejected';
  let amount: bigint;
  if (input.decision === 'accept') {
    status = 'accepted';
    amount = bill.amountPaise;
  } else if (input.decision === 'reduce') {
    amount = input.amountPaise ?? -1n;
    if (amount <= 0n || amount >= bill.amountPaise)
      throw new ValidationError('errors.expenses.badReduction');
    if (note.length < 3) throw new ValidationError('errors.expenses.reasonRequired');
    status = 'reduced';
  } else {
    if (note.length < 3) throw new ValidationError('errors.expenses.reasonRequired');
    status = 'rejected';
    amount = 0n;
  }
  if (note.length > 300) throw new ValidationError('errors.expenses.reasonLength');
  await s.tx
    .update(expenseBills)
    .set({
      lineStatus: status,
      verifiedAmountPaise: amount,
      verifierNote: note || null,
      verifiedBy: s.actor.userId,
      verifiedAt: clockNow(),
    })
    .where(eq(expenseBills.id, bill.id));
  await s.audit({
    action: `expenses.bill.${status}`,
    entityType: AUDIT.bill,
    entityId: bill.id,
    metadata: {
      claimId: claim.id,
      lineNo: bill.lineNo,
      claimed: bill.amountPaise.toString(),
      accepted: amount.toString(),
    },
  });
  await recordEvent(s, claim, {
    action: `line_${status}`,
    note: note || null,
    detail: {
      line: bill.lineNo,
      claimed: bill.amountPaise.toString(),
      accepted: amount.toString(),
    },
  });
  return { lineStatus: status, verifiedAmountPaise: amount.toString() };
}

/** Closes the verification: every line decided, then the claim goes to its approvers (regular) or is cleared of its flag (emergency). */
export async function finishVerification(
  s: ScopedSession,
  claimId: string,
  options: { now?: Date } = {},
): Promise<ClaimRow> {
  const at = options.now ?? clockNow();
  const claim = await readableClaim(s, claimId, p['expenses.claim.verify'], true);
  assertVerifier(s, claim);
  assertOpen(claim);
  const bills = await s.tx
    .select()
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claim.id))
    .orderBy(asc(expenseBills.lineNo));
  if (bills.some((b) => b.lineStatus === 'pending'))
    throw new ValidationError('errors.expenses.linesPending');
  const total = bills.reduce((acc, b) => acc + (b.verifiedAmountPaise ?? 0n), 0n);
  const reduced = bills.filter((b) => b.lineStatus === 'reduced').length;
  const rejected = bills.filter((b) => b.lineStatus === 'rejected').length;

  if (claim.kind === 'emergency') {
    if (bills.some((b) => b.lineStatus !== 'rejected' && !b.documentId)) {
      throw new ValidationError('errors.expenses.filesMissing');
    }
    const [row] = await s.tx
      .update(expenseClaims)
      .set({
        billsPending: false,
        verifiedPaise: total,
        verifierId: s.actor.userId,
        verifiedAt: at,
        updatedBy: s.actor.userId,
      })
      .where(eq(expenseClaims.id, claim.id))
      .returning();
    await s.audit({
      action: 'expenses.claim.bills_verified',
      entityType: AUDIT.claim,
      entityId: claim.id,
      after: { verified: total.toString() },
    });
    await recordEvent(s, claim, {
      action: 'bills_verified',
      detail: {
        verified: total.toString(),
        reduced,
        rejected,
        ...(claim.paidPaise !== null ? { paid: claim.paidPaise.toString() } : {}),
      },
    });
    await tellClaimant(s, claim, 'had its bills verified');
    return row!;
  }

  if (total === 0n) {
    const [row] = await s.tx
      .update(expenseClaims)
      .set({
        status: 'rejected',
        verifiedPaise: 0n,
        verifierId: s.actor.userId,
        verifiedAt: at,
        updatedBy: s.actor.userId,
      })
      .where(eq(expenseClaims.id, claim.id))
      .returning();
    await s.audit({ action: 'expenses.claim.reject', entityType: AUDIT.claim, entityId: claim.id });
    await recordEvent(s, claim, { action: 'rejected', toStatus: 'rejected', detail: { rejected } });
    await tellClaimant(s, { ...claim, serial: claim.serial }, 'was rejected');
    return row!;
  }

  const today = await orgToday(s, at);
  const book = await policyBook(s);
  let originals = false;
  for (const b of bills) {
    if ((b.verifiedAmountPaise ?? 0n) === 0n) continue;
    const policy = readLinePolicy(book, {
      gradeCode: claim.gradeCode,
      categoryCode: b.categoryCode,
      date: b.billDate,
    });
    if (policy?.originalsRequired) originals = true;
  }
  const split = splitTaxable(
    bills.map((b) => ({ amount: b.verifiedAmountPaise ?? 0n, taxable: b.taxable ?? false })),
  );
  // A line the verifier brought back inside its limit no longer needs an exception approval.
  const stillException = bills.some((b) =>
    (b.flags as BillFlag[]).some(
      (f) =>
        f.action === 'exception' &&
        (f.code === 'outside_window' ||
          BigInt(f.overPaise ?? '0') - (b.amountPaise - (b.verifiedAmountPaise ?? 0n)) > 0n),
    ),
  );
  const [row] = await s.tx
    .update(expenseClaims)
    .set({
      status: 'verified',
      verifiedPaise: total,
      taxablePaise: split.taxable,
      nonTaxablePaise: split.nonTaxable,
      originalsRequired: originals,
      hasException: stillException,
      verifierId: s.actor.userId,
      verifiedAt: at,
      updatedBy: s.actor.userId,
    })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({
    action: 'expenses.claim.verify',
    entityType: AUDIT.claim,
    entityId: claim.id,
    after: { claimed: claim.claimedPaise.toString(), verified: total.toString() },
  });
  await recordEvent(s, claim, {
    action: 'verified',
    toStatus: 'verified',
    detail: {
      claimed: claim.claimedPaise.toString(),
      verified: total.toString(),
      reduced,
      rejected,
    },
  });
  await startApproval(s, row!, total, at);
  void today;
  return row!;
}

/** The verifier sends the whole claim back to the claimant with a reason. */
export async function sendClaimBack(
  s: ScopedSession,
  claimId: string,
  comment: string,
): Promise<ClaimRow> {
  const claim = await readableClaim(s, claimId, p['expenses.claim.verify'], true);
  assertVerifier(s, claim);
  if (claim.kind !== 'regular' || claim.status !== 'submitted')
    throw new ConflictError('errors.expenses.notVerifiable');
  const note = comment.trim();
  if (note.length < 3 || note.length > 300)
    throw new ValidationError('errors.expenses.reasonRequired');
  const [row] = await s.tx
    .update(expenseClaims)
    .set({ status: 'sent_back', updatedBy: s.actor.userId })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({
    action: 'expenses.claim.send_back',
    entityType: AUDIT.claim,
    entityId: claim.id,
  });
  await recordEvent(s, claim, { action: 'sent_back', toStatus: 'sent_back', note });
  await tellClaimant(s, claim, 'was sent back to you');
  return row!;
}

/** The verifier rejects the whole claim with a reason. */
export async function rejectClaim(
  s: ScopedSession,
  claimId: string,
  comment: string,
): Promise<ClaimRow> {
  const claim = await readableClaim(s, claimId, p['expenses.claim.verify'], true);
  assertVerifier(s, claim);
  if (claim.kind !== 'regular' || claim.status !== 'submitted')
    throw new ConflictError('errors.expenses.notVerifiable');
  const note = comment.trim();
  if (note.length < 3 || note.length > 300)
    throw new ValidationError('errors.expenses.reasonRequired');
  const [row] = await s.tx
    .update(expenseClaims)
    .set({
      status: 'rejected',
      verifierId: s.actor.userId,
      verifiedAt: clockNow(),
      updatedBy: s.actor.userId,
    })
    .where(eq(expenseClaims.id, claim.id))
    .returning();
  await s.audit({ action: 'expenses.claim.reject', entityType: AUDIT.claim, entityId: claim.id });
  await recordEvent(s, claim, { action: 'rejected', toStatus: 'rejected', note });
  await tellClaimant(s, claim, 'was rejected');
  return row!;
}
