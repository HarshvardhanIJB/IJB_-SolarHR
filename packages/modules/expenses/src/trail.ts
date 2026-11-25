import { eq } from '@solarhr/db/orm';
import { expenseClaimEvents, people, users, type expenseClaims } from '@solarhr/db';
import { and } from '@solarhr/db/orm';
import type { ScopedSession } from '@solarhr/core';

/*
 * The trail of a claim: one append-only row per step, written in the transaction of the step. It is
 * what the claimant reads. Details are plain facts (a line number, amounts as digit strings); never
 * personal data.
 */

export type ClaimRow = typeof expenseClaims.$inferSelect;

export async function actorName(s: ScopedSession): Promise<string> {
  if (!s.actor.userId) return 'System';
  const [row] = await s.tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  if (row) return row.name;
  // A login with no person record (HR, finance) is named by the account.
  const [account] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), eq(users.id, s.actor.userId)));
  return account?.name ?? 'Staff';
}

export async function recordEvent(
  s: ScopedSession,
  claim: Pick<ClaimRow, 'id' | 'personId' | 'status'>,
  event: {
    action: string;
    toStatus?: string | null;
    note?: string | null;
    detail?: Record<string, string | number | boolean | null>;
    actorLabel?: string;
  },
): Promise<void> {
  await s.tx.insert(expenseClaimEvents).values({
    orgId: s.actor.orgId,
    claimId: claim.id,
    personId: claim.personId,
    action: event.action,
    fromStatus: claim.status,
    toStatus: event.toStatus ?? claim.status,
    actorUserId: s.actor.userId,
    actorName: event.actorLabel ?? (await actorName(s)),
    note: event.note ?? null,
    detail: event.detail ?? {},
  });
}
