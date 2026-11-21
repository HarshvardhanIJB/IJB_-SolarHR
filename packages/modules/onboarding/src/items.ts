import { and, eq } from '@solarhr/db/orm';
import { onboardingItems } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError } from '@solarhr/core';
import { addEvent, type CaseAccess } from './context';
import { recomputeCase, type ItemRow } from './cases';
import { nextItemState, type ItemAction, type ItemState } from './state';
import { sessionToday } from './context';

/*
 * One item at a time. Every change of an item's status goes through `moveItem`, which asks the pure
 * state file whether the action applies, writes the new status with who did it and how (the
 * candidate, or HR on their behalf), keeps the history, audits it and lets the case follow.
 */

export async function getItem(access: CaseAccess, key: string, lock = false): Promise<ItemRow> {
  const query = access.s.tx
    .select()
    .from(onboardingItems)
    .where(
      and(
        eq(onboardingItems.orgId, access.s.actor.orgId),
        eq(onboardingItems.caseId, access.row.id),
        eq(onboardingItems.key, key),
      ),
    );
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

export interface Move {
  action: ItemAction;
  /** Who is recorded as having entered the item (save, submit). Decisions record `decidedBy`. */
  reason?: string | null;
  /** Extra columns to write with the status. */
  patch?: Partial<typeof onboardingItems.$inferInsert>;
  detail?: Record<string, unknown>;
  /** Skip the recomputation of the case (the caller does it once at the end). */
  quiet?: boolean;
  /** HR decides this entry even if the item is normally only recorded (assisted mode). */
  forceReview?: boolean;
}

const EVENT_FOR: Record<ItemAction, string> = {
  save: 'saved',
  submit: 'submitted',
  accept: 'accepted',
  reject: 'rejected',
  reopen: 'reopened',
  to_follow: 'to_follow',
};

/** Moves an item to the status an action leads to, or refuses. Returns the new status. */
export async function moveItem(
  access: CaseAccess,
  item: ItemRow,
  move: Move,
): Promise<ItemState> {
  const from = item.status as ItemState;
  const to = nextItemState(from, move.action, {
    needsReview: item.needsReview || move.forceReview === true,
    toFollowAllowed: item.toFollowAllowed,
  });
  if (!to) {
    throw new ConflictError(
      from === 'accepted' ? 'errors.onboarding.itemLocked' : 'errors.onboarding.itemNotOpen',
    );
  }
  const s = access.s;
  const now = new Date();
  const entering = move.action === 'save' || move.action === 'submit' || move.action === 'to_follow';
  const deciding = move.action === 'accept' || move.action === 'reject';
  await s.tx
    .update(onboardingItems)
    .set({
      status: to,
      ...(entering
        ? { enteredBy: access.userId, enteredVia: access.via }
        : {}),
      ...(move.action === 'submit' ? { submittedAt: now, returnReason: null } : {}),
      ...(deciding ? { decidedBy: access.userId, decidedAt: now } : {}),
      ...(move.action === 'reject' || move.action === 'reopen'
        ? { returnReason: move.reason ?? null, decidedBy: access.userId, decidedAt: now }
        : {}),
      ...(move.action === 'accept' ? { returnReason: null } : {}),
      ...move.patch,
    })
    .where(eq(onboardingItems.id, item.id));
  // A save that changes nothing about the status is not worth a line of history each time.
  if (!(move.action === 'save' && from === 'in_progress')) {
    await addEvent(s, {
      caseId: access.row.id,
      itemId: item.id,
      kind: EVENT_FOR[move.action],
      reason: move.reason ?? null,
      detail: { from, to, key: item.key, via: access.via, ...(move.detail ?? {}) },
    });
  }
  if (move.action !== 'save') {
    await s.audit({
      action: `onboarding.item.${EVENT_FOR[move.action]}`,
      entityType: 'onboarding.item',
      entityId: item.id,
      before: { status: from },
      after: { status: to },
      metadata: { caseId: access.row.id, key: item.key, via: access.via },
    });
  }
  if (!move.quiet) await recomputeCase(s, access.row.id);
  return to;
}

/** A section was written: the item is in progress, entered by the caller. Accepted items cannot be edited. */
export async function markSaved(access: CaseAccess, key: string): Promise<ItemRow> {
  const item = await getItem(access, key, true);
  if (item.status === 'accepted') throw new ConflictError('errors.onboarding.itemLocked');
  if (item.status !== 'in_progress') await moveItem(access, item, { action: 'save' });
  else
    await access.s.tx
      .update(onboardingItems)
      .set({ enteredBy: access.userId, enteredVia: access.via })
      .where(eq(onboardingItems.id, item.id));
  return getItem(access, key);
}

export class IncompleteError extends ValidationError {
  constructor(readonly problems: string[]) {
    super('errors.onboarding.incomplete');
  }
}

export const today = (access: CaseAccess) => sessionToday(access.s);
