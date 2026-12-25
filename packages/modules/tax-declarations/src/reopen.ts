import { and, eq } from '@solarhr/db/orm';
import { people, taxRegimeReopens } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  assertNoSensitiveText,
  notify,
  submitForApproval,
  type ApprovalOutcomeContext,
  type ApprovalOutcomeHandler,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { AUDIT, EVENTS, REOPEN_ENTITY } from './constants';
import { requireOther, today } from './context';
import { inForceOf, openReopen, regimeStateOf } from './declarations';
import { yearByLabel } from './windows';

/*
 * A regime locked for the year is reopened only by payroll, with a reason, and a second person
 * approves. The employee then submits a new version with the other regime; the pay run applies it
 * and catches the difference up over the months left.
 */

export const reopenInput = z.strictObject({
  personId: z.uuid(),
  taxYear: z.string().min(1).max(20),
  reason: z.string().trim().min(5, 'errors.tax.reasonNeeded').max(300),
});

export async function requestReopen(
  s: ScopedSession,
  input: z.input<typeof reopenInput>,
): Promise<{ id: string }> {
  const value = reopenInput.parse(input);
  const person = await requireOther(s, value.personId, 'tax.regime.reopen');
  assertNoSensitiveText('reason', value.reason);
  const rules = await yearByLabel(s, value.taxYear);
  if (!rules) throw new NotFoundError();
  const inForce = await inForceOf(s, person.personId, rules);
  const state = await regimeStateOf(s, person.personId, rules, inForce, await today(s));
  if (await openReopen(s, person.personId, rules.label))
    throw new ConflictError('errors.tax.reopenWaiting');
  if (!state.locked) throw new ConflictError('errors.tax.notLocked');
  const [row] = await s.tx
    .insert(taxRegimeReopens)
    .values({
      orgId: s.actor.orgId,
      personId: person.personId,
      taxYear: rules.label,
      reason: value.reason,
      requestedBy: s.actor.userId!,
    })
    .returning({ id: taxRegimeReopens.id });
  await s.audit({
    action: 'request',
    entityType: AUDIT.reopen,
    entityId: row!.id,
    metadata: { taxYear: rules.label },
  });
  await submitForApproval(s, {
    entityType: REOPEN_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Reopen the tax regime of ${person.fullName}, ${rules.label}`,
    facts: { subjectId: person.personId },
  });
  return { id: row!.id };
}

async function decide(
  { session, trusted, request }: ApprovalOutcomeContext,
  status: 'approved' | 'rejected' | 'withdrawn',
): Promise<void> {
  // The row policies let a verifier or the administrator decide: the approver's own user id is still
  // the signed-in one on this transaction.
  const [row] = await trusted.tx
    .select()
    .from(taxRegimeReopens)
    .where(
      and(
        eq(taxRegimeReopens.orgId, trusted.actor.orgId),
        eq(taxRegimeReopens.id, request.entityId),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  if (row.status !== 'pending') throw new ConflictError('errors.tax.alreadyDecided');
  await trusted.tx
    .update(taxRegimeReopens)
    .set({
      status,
      decidedBy: status === 'withdrawn' ? null : session.actor.userId,
      decidedAt: new Date(),
    })
    .where(eq(taxRegimeReopens.id, row.id));
  if (status !== 'approved') return;
  const [person] = await trusted.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, trusted.actor.orgId), eq(people.id, row.personId)));
  if (person?.userId)
    await notify(session, {
      event: EVENTS.regimeReopened,
      recipients: [person.userId],
      vars: {},
      link: { path: `/staff/me/tax?year=${row.taxYear}` },
    });
}

export const onReopenApproved: ApprovalOutcomeHandler = (context) => decide(context, 'approved');
export const onReopenRejected: ApprovalOutcomeHandler = (context) => decide(context, 'rejected');
export const onReopenWithdrawn: ApprovalOutcomeHandler = (context) => decide(context, 'withdrawn');
