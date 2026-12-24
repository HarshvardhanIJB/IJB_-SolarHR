import { and, eq, inArray } from '@solarhr/db/orm';
import {
  legalEntities,
  locations,
  pettyCashChanges,
  pettyCashDrafts,
  pettyCashFloats,
  pettyCashReplenishments,
  people,
  users,
  type PettyDenominations,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  assertEntityOpenOn,
  assertLocationOpenOn,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import {
  custodianFloat,
  isCustodian,
  lockFloat,
  managedFloat,
  mayManage,
  orgToday,
  ownPersonId,
  personNames,
  readableFloat,
  trustedSession,
  type FloatRow,
} from './access';
import { AUDIT, FLOAT_CHANGE_ENTITY } from './constants';
import { checkDenominations } from './days';
import { insertVoucher } from './posting';
import { countedPaise } from './pure/cash';
import { assertWithinLimit } from './limits';
import { changesResource, floatsResource } from './resources';
import { MAX_AMOUNT_PAISE } from './vouchers';

/*
 * Opening a float, its limit, topping it up and handing it over are money changes: one user asks,
 * another approves (the engine never lets a custodian approve for their own float), and the float
 * moves only under the approved change.
 */

export type ChangeRow = typeof pettyCashChanges.$inferSelect;

async function changeRow(s: ScopedSession, id: string, lock = false): Promise<ChangeRow> {
  const query = s.tx
    .select()
    .from(pettyCashChanges)
    .where(and(eq(pettyCashChanges.orgId, s.actor.orgId), eq(pettyCashChanges.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new NotFoundError('errors.pettycash.notFound');
  return row;
}

function amount(value: bigint, code = 'errors.pettycash.badAmount'): bigint {
  if (value <= 0n || value > MAX_AMOUNT_PAISE) throw new ValidationError(code);
  return value;
}

/** A custodian must be an active person with a login: they are the one who records and signs. */
async function custodianCandidate(s: ScopedSession, personId: string) {
  const person = (await personNames(s, [personId])).get(personId);
  if (!person) throw new ValidationError('errors.pettycash.unknownPerson');
  if (!person.userId) throw new ValidationError('errors.pettycash.custodianNoLogin');
  return person;
}

async function submitChange(
  s: ScopedSession,
  change: ChangeRow,
  float: { code: string },
  what: string,
): Promise<void> {
  const request = await submitForApproval(s, {
    entityType: FLOAT_CHANGE_ENTITY,
    entityId: change.id,
    makerId: change.requestedBy,
    title: `Petty cash ${float.code}: ${what}`,
    facts: {
      amountPaise: change.amountPaise ?? change.proposedLimitPaise ?? 0n,
      legalEntityId: change.legalEntityId,
      subjectId: change.custodianPersonId,
    },
  });
  await trustedSession(s)
    .tx.update(pettyCashChanges)
    .set({ approvalRequestId: request.id })
    .where(eq(pettyCashChanges.id, change.id));
}

export interface OpenFloatInput {
  code: string;
  name: string;
  legalEntityId: string;
  locationId: string;
  custodianPersonId: string;
  limitPaise: bigint;
  openingPaise: bigint;
}

export async function proposeFloat(
  s: ScopedSession,
  input: OpenFloatInput,
): Promise<{ floatId: string; changeId: string }> {
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!/^[A-Z0-9][A-Z0-9-]{1,11}$/.test(code)) {
    throw new ValidationError('errors.pettycash.badCode');
  }
  if (name.length < 3 || name.length > 80) throw new ValidationError('errors.pettycash.nameLength');
  const limit = amount(input.limitPaise);
  const opening = amount(input.openingPaise);
  if (opening > limit) throw new ValidationError('errors.pettycash.overFloatLimit');
  const [location] = await s.tx
    .select({ legalEntityId: locations.legalEntityId })
    .from(locations)
    .where(and(eq(locations.orgId, s.actor.orgId), eq(locations.id, input.locationId)));
  const [entity] = await s.tx
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, input.legalEntityId)));
  if (!entity || !location || location.legalEntityId !== input.legalEntityId) {
    throw new ValidationError('errors.pettycash.locationEntity');
  }
  const today = await orgToday(s);
  await assertEntityOpenOn(s.tx, s.actor.orgId, input.legalEntityId, today);
  await assertLocationOpenOn(s.tx, s.actor.orgId, input.locationId, today);
  await custodianCandidate(s, input.custodianPersonId);
  await assertNotOwnFloat(s, input.custodianPersonId);
  const [taken] = await s.tx
    .select({ id: pettyCashFloats.id })
    .from(pettyCashFloats)
    .where(and(eq(pettyCashFloats.orgId, s.actor.orgId), eq(pettyCashFloats.code, code)));
  if (taken) throw new ConflictError('errors.pettycash.codeTaken');

  const float = await s.create(floatsResource, {
    code,
    name,
    legalEntityId: input.legalEntityId,
    locationId: input.locationId,
    custodianPersonId: input.custodianPersonId,
    limitPaise: limit,
  });
  const change = await s.create(changesResource, {
    floatId: float.id,
    kind: 'open',
    legalEntityId: float.legalEntityId,
    custodianPersonId: input.custodianPersonId,
    proposedCustodianPersonId: input.custodianPersonId,
    proposedLimitPaise: limit,
    amountPaise: opening,
    requestedBy: s.actor.userId!,
  });
  await submitChange(s, change, float, 'open a float');
  return { floatId: float.id, changeId: change.id };
}

/** A float accounts may ask money for: not one they hold themself. */
async function activeManagedFloat(s: ScopedSession, floatId: string): Promise<FloatRow> {
  await managedFloat(s, floatId);
  const float = await lockFloat(s, floatId);
  if (float.status !== 'active') throw new ConflictError('errors.pettycash.floatNotOpen');
  await assertNotOwnFloat(s, float.custodianPersonId);
  return float;
}

/** Whoever holds the cash does not ask for more of it, nor for its limit. */
async function assertNotOwnFloat(s: ScopedSession, custodianPersonId: string): Promise<void> {
  if ((await ownPersonId(s)) === custodianPersonId) {
    throw new AccessDeniedError('errors.pettycash.custodianCannotAsk');
  }
}

/** Refuses a second open change of one kind on a float, in words. */
async function assertNoneOpen(s: ScopedSession, floatId: string, kind: string): Promise<void> {
  const [open] = await s.tx
    .select({ id: pettyCashChanges.id })
    .from(pettyCashChanges)
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        eq(pettyCashChanges.floatId, floatId),
        eq(pettyCashChanges.kind, kind),
        inArray(pettyCashChanges.status, ['signing', 'pending']),
      ),
    );
  if (open) throw new ConflictError('errors.pettycash.alreadyRequested');
}

export async function proposeLimit(
  s: ScopedSession,
  input: { floatId: string; limitPaise: bigint; reason: string },
): Promise<{ changeId: string }> {
  const float = await activeManagedFloat(s, input.floatId);
  const limit = amount(input.limitPaise);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300) {
    throw new ValidationError('errors.pettycash.reasonLength');
  }
  if (limit === float.limitPaise) throw new ValidationError('errors.pettycash.nothingToChange');
  await assertWithinLimit(s, float, {
    limitPaise: limit,
    code: 'errors.pettycash.limitBelowHeld',
  });
  await assertNoneOpen(s, float.id, 'limit');
  const change = await s.create(changesResource, {
    floatId: float.id,
    kind: 'limit',
    legalEntityId: float.legalEntityId,
    custodianPersonId: float.custodianPersonId,
    proposedLimitPaise: limit,
    reason,
    requestedBy: s.actor.userId!,
  });
  await submitChange(s, change, float, 'change the float limit');
  return { changeId: change.id };
}

export async function proposeTopUp(
  s: ScopedSession,
  input: { floatId: string; amountPaise: bigint; reason: string },
): Promise<{ changeId: string }> {
  const float = await activeManagedFloat(s, input.floatId);
  const value = amount(input.amountPaise);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300) {
    throw new ValidationError('errors.pettycash.reasonLength');
  }
  await assertWithinLimit(s, float, { adding: value });
  await assertNoneOpen(s, float.id, 'topup');
  const change = await s.create(changesResource, {
    floatId: float.id,
    kind: 'topup',
    legalEntityId: float.legalEntityId,
    custodianPersonId: float.custodianPersonId,
    amountPaise: value,
    reason,
    requestedBy: s.actor.userId!,
  });
  await submitChange(s, change, float, 'top up');
  return { changeId: change.id };
}

/** The custodian confirms the opening cash or a top-up arrived: its receipt voucher is posted. */
export async function receiveCash(s: ScopedSession, changeId: string) {
  const found = await changeRow(s, changeId);
  if (!found.floatId || (found.kind !== 'open' && found.kind !== 'topup')) {
    throw new NotFoundError('errors.pettycash.notFound');
  }
  const float = await custodianFloat(s, found.floatId);
  const change = await changeRow(s, changeId, true);
  if (change.status !== 'approved' || change.receivedAt) {
    throw new ConflictError('errors.pettycash.notApproved');
  }
  await assertWithinLimit(s, float);
  const opening = change.kind === 'open';
  const voucher = await insertVoucher(s, float, {
    type: 'receipt',
    source: opening ? 'opening' : 'topup',
    party: 'Accounts',
    purpose: opening ? 'Opening cash' : 'Top-up',
    amountPaise: change.amountPaise!,
    changeId: change.id,
    approvedBy: change.decidedBy,
  });
  await s.tx
    .update(pettyCashChanges)
    .set({ receivedBy: s.actor.userId, receivedAt: new Date() })
    .where(eq(pettyCashChanges.id, change.id));
  await s.audit({
    action: 'pettycash.cash.receive',
    entityType: AUDIT.change,
    entityId: change.id,
    after: { voucher: voucher.label, amountPaise: change.amountPaise!.toString() },
  });
  return voucher;
}

/** False once a person has left or lost their login: they can no longer sign anything. */
async function canSign(s: ScopedSession, personId: string): Promise<boolean> {
  const rows = await s.tx
    .select({ id: people.id })
    .from(people)
    .innerJoin(users, eq(users.id, people.userId))
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        eq(people.id, personId),
        eq(people.active, true),
        eq(users.status, 'active'),
      ),
    );
  return rows.length > 0;
}

export interface CallOffInput {
  floatId: string;
  /** The approved opening or top-up that never arrived, or … */
  changeId?: string | null | undefined;
  /** … the approved replenishment that never arrived. */
  replenishmentId?: string | null | undefined;
  reason: string;
}

/**
 * Approved cash that did not come (a failed or cancelled payment) is called off: accounts asks with
 * a reason, another person approves, and what it held is free again. The custodian cannot do it.
 */
export async function proposeCallOff(
  s: ScopedSession,
  input: CallOffInput,
): Promise<{ changeId: string }> {
  const float = await activeManagedFloat(s, input.floatId);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300) {
    throw new ValidationError('errors.pettycash.reasonLength');
  }
  if (!!input.changeId === !!input.replenishmentId) {
    throw new ValidationError('errors.pettycash.notFound');
  }
  let amountPaise: bigint;
  if (input.changeId) {
    const target = await changeRow(s, input.changeId, true);
    if (
      target.floatId !== float.id ||
      (target.kind !== 'open' && target.kind !== 'topup') ||
      target.status !== 'approved' ||
      target.receivedAt
    ) {
      throw new ConflictError('errors.pettycash.notCallable');
    }
    amountPaise = target.amountPaise!;
  } else {
    const [target] = await s.tx
      .select()
      .from(pettyCashReplenishments)
      .where(
        and(
          eq(pettyCashReplenishments.orgId, s.actor.orgId),
          eq(pettyCashReplenishments.id, input.replenishmentId!),
        ),
      )
      .for('update');
    if (!target || target.floatId !== float.id || target.status !== 'approved') {
      throw new ConflictError('errors.pettycash.notCallable');
    }
    amountPaise = target.amountPaise;
  }
  const [asked] = await s.tx
    .select({ id: pettyCashChanges.id })
    .from(pettyCashChanges)
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        eq(pettyCashChanges.floatId, float.id),
        eq(pettyCashChanges.kind, 'call_off'),
        eq(pettyCashChanges.status, 'pending'),
        input.changeId
          ? eq(pettyCashChanges.targetChangeId, input.changeId)
          : eq(pettyCashChanges.targetReplenishmentId, input.replenishmentId!),
      ),
    );
  if (asked) throw new ConflictError('errors.pettycash.alreadyRequested');
  const change = await s.create(changesResource, {
    floatId: float.id,
    kind: 'call_off',
    legalEntityId: float.legalEntityId,
    custodianPersonId: float.custodianPersonId,
    targetChangeId: input.changeId ?? null,
    targetReplenishmentId: input.replenishmentId ?? null,
    amountPaise,
    reason,
    requestedBy: s.actor.userId!,
  });
  await submitChange(s, change, float, 'call off cash not received');
  return { changeId: change.id };
}

export interface HandoverInput {
  floatId: string;
  incomingPersonId: string;
  denominations: PettyDenominations;
  reason?: string | null | undefined;
}

/**
 * Starts a handover with a count. The float takes no voucher until it ends. Both custodians sign,
 * then another person approves; any difference stays on record against the outgoing custodian. When
 * the outgoing custodian has left or lost their login, accounts says why, the incoming one signs
 * alone and the approver reads that.
 */
export async function startHandover(
  s: ScopedSession,
  input: HandoverInput,
): Promise<{ changeId: string }> {
  await readableFloat(s, input.floatId);
  const float = await lockFloat(s, input.floatId);
  if (!(await isCustodian(s, float)) && !(await mayManage(s, float))) {
    throw new AccessDeniedError();
  }
  if (float.status !== 'active') throw new ConflictError('errors.pettycash.floatNotOpen');
  if (input.incomingPersonId === float.custodianPersonId) {
    throw new ValidationError('errors.pettycash.sameCustodian');
  }
  await custodianCandidate(s, input.incomingPersonId);
  await assertNoneOpen(s, float.id, 'handover');
  const [waiting] = await s.tx
    .select({ id: pettyCashDrafts.id })
    .from(pettyCashDrafts)
    .where(
      and(
        eq(pettyCashDrafts.orgId, s.actor.orgId),
        eq(pettyCashDrafts.floatId, float.id),
        inArray(pettyCashDrafts.status, ['awaiting_approval', 'approved']),
      ),
    )
    .limit(1);
  if (waiting) throw new ConflictError('errors.pettycash.paymentsWaiting');
  const denominations = checkDenominations(input.denominations);
  const counted = countedPaise(denominations);
  const variance = counted - float.balancePaise;
  const reason = input.reason?.trim() || null;
  const outgoingAbsent = !(await canSign(s, float.custodianPersonId));
  if (variance !== 0n && (reason?.length ?? 0) < 5) {
    throw new ValidationError('errors.pettycash.reasonNeeded');
  }
  if (outgoingAbsent && (reason?.length ?? 0) < 5) {
    throw new ValidationError('errors.pettycash.absentReason');
  }
  const change = await trustedSession(s).create(changesResource, {
    floatId: float.id,
    kind: 'handover',
    status: 'signing',
    legalEntityId: float.legalEntityId,
    custodianPersonId: float.custodianPersonId,
    proposedCustodianPersonId: input.incomingPersonId,
    denominations,
    bookPaise: float.balancePaise,
    countedPaise: counted,
    variancePaise: variance,
    reason,
    outgoingAbsent,
    requestedBy: s.actor.userId!,
  });
  await s.audit({
    action: 'pettycash.handover.start',
    entityType: AUDIT.change,
    entityId: change.id,
    after: {
      floatId: float.id,
      bookPaise: float.balancePaise.toString(),
      countedPaise: counted.toString(),
      variancePaise: variance.toString(),
      ...(outgoingAbsent ? { outgoingAbsent, reason } : {}),
    },
  });
  return { changeId: change.id };
}

async function openHandover(s: ScopedSession, changeId: string): Promise<ChangeRow> {
  const found = await changeRow(s, changeId);
  if (found.kind !== 'handover') throw new NotFoundError('errors.pettycash.notFound');
  await lockFloat(s, found.floatId!);
  const change = await changeRow(s, changeId, true);
  if (change.status !== 'signing') throw new ConflictError('errors.pettycash.notSigning');
  return change;
}

export async function signHandover(
  s: ScopedSession,
  changeId: string,
): Promise<{ bothSigned: boolean }> {
  const found = await changeRow(s, changeId);
  const me = await ownPersonId(s);
  // Only the two custodians learn that the handover exists.
  if (!me || (me !== found.custodianPersonId && me !== found.proposedCustodianPersonId)) {
    throw new NotFoundError('errors.pettycash.notFound');
  }
  const change = await openHandover(s, changeId);
  const outgoing = me === change.custodianPersonId;
  if (outgoing ? change.outgoingSignedAt : change.incomingSignedAt) {
    throw new ConflictError('errors.pettycash.alreadySigned');
  }
  const [signed] = await s.tx
    .update(pettyCashChanges)
    .set(
      outgoing
        ? { outgoingSignedBy: s.actor.userId, outgoingSignedAt: new Date() }
        : { incomingSignedBy: s.actor.userId, incomingSignedAt: new Date() },
    )
    .where(eq(pettyCashChanges.id, change.id))
    .returning();
  await s.audit({
    action: 'pettycash.handover.sign',
    entityType: AUDIT.change,
    entityId: change.id,
    metadata: { as: outgoing ? 'outgoing' : 'incoming' },
  });
  if (!signed!.incomingSignedAt || (!signed!.outgoingSignedAt && !signed!.outgoingAbsent)) {
    return { bothSigned: false };
  }
  await s.tx
    .update(pettyCashChanges)
    .set({ status: 'pending' })
    .where(eq(pettyCashChanges.id, change.id));
  const [float] = await s.tx
    .select({ code: pettyCashFloats.code })
    .from(pettyCashFloats)
    .where(eq(pettyCashFloats.id, change.floatId!));
  await submitChange(s, signed!, float!, 'hand over to a new custodian');
  return { bothSigned: true };
}

/** Takes back a handover nobody has sent for approval yet. */
export async function cancelHandover(s: ScopedSession, changeId: string): Promise<void> {
  const found = await changeRow(s, changeId);
  const me = await ownPersonId(s);
  const [float] = await s.tx
    .select()
    .from(pettyCashFloats)
    .where(eq(pettyCashFloats.id, found.floatId!));
  const party = !!me && (me === found.custodianPersonId || me === found.proposedCustodianPersonId);
  if (!party && !(await mayManage(s, float!))) {
    throw new NotFoundError('errors.pettycash.notFound');
  }
  const change = await openHandover(s, changeId);
  await s.tx
    .update(pettyCashChanges)
    .set({ status: 'withdrawn' })
    .where(eq(pettyCashChanges.id, change.id));
  await s.audit({
    action: 'pettycash.handover.withdraw',
    entityType: AUDIT.change,
    entityId: change.id,
  });
}
