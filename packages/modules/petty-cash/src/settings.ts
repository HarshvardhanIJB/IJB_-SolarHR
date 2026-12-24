import { and, eq } from '@solarhr/db/orm';
import { pettyCashChanges, pettyCashFloats, pettyCashSettings } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  grantsFor,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { orgToday, ownPersonId, trustedSession } from './access';
import { cashLimitOn } from './cash-limit';
import { SETTINGS_ENTITY } from './constants';
import { pettyCashPermissions as p } from './permissions';
import { settingsNow } from './posting';
import { changesResource } from './resources';
import { MAX_AMOUNT_PAISE } from './vouchers';

/* The limits are data; loosening or tightening them is asked by one user and approved by another. */

export async function getSettings(s: ScopedSession) {
  if (!hasPermission(s.actor, p['pettycash.settings.read'])) throw new AccessDeniedError();
  const row = await settingsNow(s);
  return {
    voucherLimitPaise: row.voucherLimitPaise,
    varianceReviewPaise: row.varianceReviewPaise,
    duplicateNeedsApproval: row.duplicateNeedsApproval,
    backdateLimitDays: row.backdateLimitDays,
    cashLimit: await cashLimitOn(s, await orgToday(s)),
  };
}

export interface SettingsInput {
  voucherLimitPaise: bigint;
  varianceReviewPaise: bigint;
  duplicateNeedsApproval: boolean;
  backdateLimitDays: number;
  reason: string;
}

export async function proposeSettings(
  s: ScopedSession,
  input: SettingsInput,
): Promise<{ changeId: string }> {
  // Limits are organisation-wide, so only an organisation-wide grant changes them.
  const wide = grantsFor(s.actor, p['pettycash.settings.manage']).some(
    (grant) => grant.scopeType === 'all',
  );
  if (!wide) throw new AccessDeniedError();
  for (const value of [input.voucherLimitPaise, input.varianceReviewPaise]) {
    if (value < 0n || value > MAX_AMOUNT_PAISE) {
      throw new ValidationError('errors.pettycash.badAmount');
    }
  }
  if (
    !Number.isInteger(input.backdateLimitDays) ||
    input.backdateLimitDays < 0 ||
    input.backdateLimitDays > 365
  ) {
    throw new ValidationError('errors.pettycash.badDays');
  }
  // The limits bind every float, so nobody who holds one asks to move them.
  const me = await ownPersonId(s);
  if (me) {
    const held = await s.tx
      .select({ id: pettyCashFloats.id })
      .from(pettyCashFloats)
      .where(
        and(
          eq(pettyCashFloats.orgId, s.actor.orgId),
          eq(pettyCashFloats.custodianPersonId, me),
          eq(pettyCashFloats.status, 'active'),
        ),
      )
      .limit(1);
    if (held.length > 0) throw new AccessDeniedError('errors.pettycash.custodianCannotAsk');
  }
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300) {
    throw new ValidationError('errors.pettycash.reasonLength');
  }
  const now = await settingsNow(s);
  if (
    now.voucherLimitPaise === input.voucherLimitPaise &&
    now.varianceReviewPaise === input.varianceReviewPaise &&
    now.duplicateNeedsApproval === input.duplicateNeedsApproval &&
    now.backdateLimitDays === input.backdateLimitDays
  ) {
    throw new ValidationError('errors.pettycash.nothingToChange');
  }
  const [open] = await s.tx
    .select({ id: pettyCashChanges.id })
    .from(pettyCashChanges)
    .where(
      and(
        eq(pettyCashChanges.orgId, s.actor.orgId),
        eq(pettyCashChanges.kind, 'settings'),
        eq(pettyCashChanges.status, 'pending'),
      ),
    );
  if (open) throw new ConflictError('errors.pettycash.alreadyRequested');
  const change = await trustedSession(s).create(changesResource, {
    floatId: null,
    kind: 'settings',
    voucherLimitPaise: input.voucherLimitPaise,
    varianceReviewPaise: input.varianceReviewPaise,
    duplicateNeedsApproval: input.duplicateNeedsApproval,
    backdateLimitDays: input.backdateLimitDays,
    reason,
    requestedBy: s.actor.userId!,
  });
  const request = await submitForApproval(s, {
    entityType: SETTINGS_ENTITY,
    entityId: change.id,
    makerId: s.actor.userId!,
    title: 'Petty cash: change the limits',
    facts: {},
  });
  await trustedSession(s)
    .tx.update(pettyCashChanges)
    .set({ approvalRequestId: request.id })
    .where(eq(pettyCashChanges.id, change.id));
  await s.audit({
    action: 'pettycash.settings.propose',
    entityType: 'pettycash.change',
    entityId: change.id,
    before: {
      voucherLimitPaise: now.voucherLimitPaise.toString(),
      varianceReviewPaise: now.varianceReviewPaise.toString(),
      duplicateNeedsApproval: now.duplicateNeedsApproval,
      backdateLimitDays: now.backdateLimitDays,
    },
    after: {
      voucherLimitPaise: input.voucherLimitPaise.toString(),
      varianceReviewPaise: input.varianceReviewPaise.toString(),
      duplicateNeedsApproval: input.duplicateNeedsApproval,
      backdateLimitDays: input.backdateLimitDays,
    },
  });
  return { changeId: change.id };
}

/** Applies an approved settings change (the database accepts no other write). */
export async function applySettings(s: ScopedSession, changeId: string): Promise<void> {
  const [change] = await s.tx
    .select()
    .from(pettyCashChanges)
    .where(eq(pettyCashChanges.id, changeId));
  if (!change || change.kind !== 'settings') {
    throw new ConflictError('errors.pettycash.notFound');
  }
  await s.tx
    .update(pettyCashSettings)
    .set({
      voucherLimitPaise: change.voucherLimitPaise!,
      varianceReviewPaise: change.varianceReviewPaise!,
      duplicateNeedsApproval: change.duplicateNeedsApproval!,
      backdateLimitDays: change.backdateLimitDays!,
      appliedChangeId: change.id,
      updatedBy: s.actor.userId,
    })
    .where(eq(pettyCashSettings.orgId, s.actor.orgId));
}
