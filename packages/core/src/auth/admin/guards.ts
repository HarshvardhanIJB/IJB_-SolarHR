import { and, eq } from '@solarhr/db/orm';
import { accountGuards, type Executor } from '@solarhr/db';
import type { Actor } from '../../access/actor';
import { writeAudit } from '../../audit/audit';
import { ValidationError } from '../../errors';
import { isGuarded, withOwnerRights } from './shared';

/*
 * Guards: a module marks a login whose contact, state or second factor must never change without a
 * second user, whatever roles it holds (the helpdesk marks committee members, so nobody can quietly
 * take over a committee member's login). The `users` trigger of migration 0044 reads the same rows.
 * Call these on the module's own transaction; they write with the owner's rights and audit as `actor`.
 */

export interface GuardRef {
  userId: string;
  /** Who guards it, as `<module>.<reason>`, for example `helpdesk.committee`. */
  source: string;
  /** The module's own record (a committee id), when there is one. */
  sourceRef?: string;
}

const SOURCE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export async function markAccountGuarded(tx: Executor, actor: Actor, ref: GuardRef): Promise<void> {
  if (!SOURCE.test(ref.source)) throw new ValidationError('errors.access.guardSource');
  await withOwnerRights(tx, async () => {
    const inserted = await tx
      .insert(accountGuards)
      .values({
        orgId: actor.orgId,
        userId: ref.userId,
        source: ref.source,
        sourceRef: ref.sourceRef ?? '',
      })
      .onConflictDoNothing()
      .returning({ id: accountGuards.id });
    if (inserted.length > 0) {
      await writeAudit(tx, actor, {
        action: 'access.guard_added',
        entityType: 'core.user',
        entityId: ref.userId,
        metadata: { source: ref.source, sourceRef: ref.sourceRef ?? null },
      });
    }
  });
}

export async function unmarkAccountGuarded(
  tx: Executor,
  actor: Actor,
  ref: GuardRef,
): Promise<void> {
  await withOwnerRights(tx, async () => {
    const removed = await tx
      .delete(accountGuards)
      .where(
        and(
          eq(accountGuards.orgId, actor.orgId),
          eq(accountGuards.userId, ref.userId),
          eq(accountGuards.source, ref.source),
          eq(accountGuards.sourceRef, ref.sourceRef ?? ''),
        ),
      )
      .returning({ id: accountGuards.id });
    if (removed.length > 0) {
      await writeAudit(tx, actor, {
        action: 'access.guard_removed',
        entityType: 'core.user',
        entityId: ref.userId,
        metadata: { source: ref.source, sourceRef: ref.sourceRef ?? null },
      });
    }
  });
}

/** True when a change to this login needs a second user (a sensitive role, or a guard). */
export function isAccountGuarded(tx: Executor, orgId: string, userId: string): Promise<boolean> {
  return isGuarded(tx, orgId, userId);
}
