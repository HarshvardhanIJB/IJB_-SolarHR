import { and, asc, eq } from '@solarhr/db/orm';
import { onboardingKitReveals, type Executor } from '@solarhr/db';
import {
  ConflictError,
  defineApprovalEntity,
  submitForApproval,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { KIT_REVEAL_ENTITY } from '../permissions';
import { builtinAnswer, fullAskedBy } from './answers';
import type { FormDefinition } from './model';

/*
 * Which sealed values (identity numbers, the bank account, declared tax amounts) a joining form prints
 * in full. Saving a form that asks for more than has
 * been approved opens a request another person decides; until then those numbers print masked. A
 * form that asks for less is in force at once. Every step is audited.
 */

const AUDIT = 'onboarding.kit';

export interface RevealStanding {
  approved: string[];
  waiting: string[] | null;
}

async function rows(ex: Executor, orgId: string) {
  return ex
    .select()
    .from(onboardingKitReveals)
    .where(eq(onboardingKitReveals.orgId, orgId))
    .orderBy(asc(onboardingKitReveals.decidedAt), asc(onboardingKitReveals.createdAt));
}

/** Per form code: what may print in full now, and what waits for its second person. No permission check. */
export async function revealStandings(
  ex: Executor,
  orgId: string,
): Promise<Map<string, RevealStanding>> {
  const out = new Map<string, RevealStanding>();
  for (const row of await rows(ex, orgId)) {
    const standing = out.get(row.formCode) ?? { approved: [], waiting: null };
    if (row.status === 'approved') standing.approved = row.identifiers;
    if (row.status === 'pending') standing.waiting = row.identifiers;
    out.set(row.formCode, standing);
  }
  return out;
}

export async function approvedFullOf(
  ex: Executor,
  orgId: string,
): Promise<Map<string, ReadonlySet<string>>> {
  const standings = await revealStandings(ex, orgId);
  return new Map([...standings].map(([code, s]) => [code, new Set(s.approved)]));
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

const words = (refs: readonly string[]) =>
  refs
    .map((ref) =>
      ref === 'tax.heads' ? 'declared deductions' : (builtinAnswer(ref)?.label ?? ref),
    )
    .join(', ');

/** Called with the forms just saved, on the saver's own session (their permission was checked). */
export async function proposeReveals(
  s: ScopedSession,
  forms: readonly FormDefinition[],
): Promise<void> {
  const orgId = s.actor.orgId;
  const standings = await revealStandings(s.tx, orgId);
  for (const form of forms) {
    const asked = fullAskedBy(form).sort();
    const standing = standings.get(form.code) ?? { approved: [], waiting: null };
    const added = asked.filter((ref) => !standing.approved.includes(ref));
    if (added.length === 0) {
      if (same(asked, standing.approved)) continue;
      // Less than before shows less, so it needs nobody else.
      await s.tx.insert(onboardingKitReveals).values({
        orgId,
        formCode: form.code,
        identifiers: asked,
        status: 'approved',
        decidedBy: s.actor.userId,
        decidedAt: new Date(),
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      });
      await s.audit({
        action: 'onboarding.kit.reveal.reduced',
        entityType: AUDIT,
        entityId: orgId,
        metadata: { form: form.code, inFull: asked },
      });
      continue;
    }
    if (standing.waiting) {
      if (same(asked, standing.waiting)) continue;
      throw new ConflictError('errors.onboarding.kit.revealWaiting', form.code);
    }
    const [row] = await s.tx
      .insert(onboardingKitReveals)
      .values({
        orgId,
        formCode: form.code,
        identifiers: asked,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning();
    await submitForApproval(s, {
      entityType: KIT_REVEAL_ENTITY,
      entityId: row!.id,
      makerId: s.actor.userId!,
      title: `Joining form ${form.code}: print ${words(added)} in full`,
      facts: {},
    });
    await s.audit({
      action: 'onboarding.kit.reveal.proposed',
      entityType: AUDIT,
      entityId: row!.id,
      metadata: { form: form.code, inFull: asked },
    });
  }
}

async function decide(
  { session, trusted, request }: ApprovalOutcomeContext,
  status: 'approved' | 'rejected' | 'withdrawn',
) {
  const [row] = await trusted.tx
    .select()
    .from(onboardingKitReveals)
    .where(
      and(
        eq(onboardingKitReveals.orgId, trusted.actor.orgId),
        eq(onboardingKitReveals.id, request.entityId),
      ),
    )
    .for('update');
  if (!row || row.status !== 'pending')
    throw new ConflictError('errors.onboarding.kit.revealNotWaiting');
  if (status === 'approved' && row.createdBy === session.actor.userId)
    throw new ConflictError('errors.onboarding.kit.revealOwnApproval');
  await trusted.tx
    .update(onboardingKitReveals)
    .set({ status, decidedBy: session.actor.userId, decidedAt: new Date() })
    .where(eq(onboardingKitReveals.id, row.id));
  await session.audit({
    action: `onboarding.kit.reveal.${status}`,
    entityType: AUDIT,
    entityId: row.id,
    metadata: { form: row.formCode, inFull: row.identifiers },
  });
}

let registered = false;
export function registerKitRevealApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: KIT_REVEAL_ENTITY,
    subject: 'none',
    noSubjectReason:
      'Which numbers a company form prints is how the paper looks, not anything about one person.',
    readPermission: 'onboarding.settings.manage',
    onApproved: (context) => decide(context, 'approved'),
    onRejected: (context) => decide(context, 'rejected'),
    onWithdrawn: (context) => decide(context, 'withdrawn'),
  });
}
