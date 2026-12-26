import {
  ConflictError,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { readSignaturePolicy, type SignaturePolicy } from '@solarhr/core/esign';
import { and, eq } from '@solarhr/db/orm';
import { signaturePolicyChanges, users } from '@solarhr/db';
import { loadKit, signatureSlots } from '@solarhr/module-onboarding';
import { z } from 'zod';
import { POLICY_ENTITY } from './constants';
import { can, need, needOrgWide, orgToday, userOf } from './context';

/*
 * Which signature methods the company counts. One user proposes, another approves. Offers, letters
 * and handovers can only be signed on screen, so typed or drawn always stays on.
 */

export const policyInput = z.object({
  typed: z.boolean(),
  drawn: z.boolean(),
  paper: z.boolean(),
  reason: z.string().trim().min(5).max(500),
});
export type PolicyInput = z.infer<typeof policyInput>;

export interface PolicyView {
  current: SignaturePolicy;
  pending:
    | (SignaturePolicy & {
        reason: string;
        proposedBy: string;
        approvalRequestId: string | null;
      })
    | null;
  mayPropose: boolean;
  /** The company's joining forms that switching paper off would affect, as they stand today. */
  paperForms: { code: string; title: string; paperOnly: boolean; exitReturn: boolean }[];
}

/** Forms with a box signed on paper only, or a line returned at exit, whose scan HR files. */
async function formsNeedingPaper(s: ScopedSession): Promise<PolicyView['paperForms']> {
  const kit = await loadKit(s.tx, s.actor.orgId, await orgToday(s));
  return (kit?.forms ?? []).flatMap((form) => {
    const slots = signatureSlots(form);
    const paperOnly = slots.some((slot) => slot.how === 'paper');
    const exitReturn = slots.some((slot) => slot.atExit);
    return paperOnly || exitReturn
      ? [{ code: form.code, title: form.title, paperOnly, exitReturn }]
      : [];
  });
}

export async function getSignaturePolicy(s: ScopedSession): Promise<PolicyView> {
  if (!can(s, 'vault.policy.manage')) need(s, 'vault.file.read');
  const [pending] = await s.tx
    .select({
      typed: signaturePolicyChanges.typedAccepted,
      drawn: signaturePolicyChanges.drawnAccepted,
      paper: signaturePolicyChanges.paperAccepted,
      reason: signaturePolicyChanges.reason,
      proposedBy: users.name,
      approvalRequestId: signaturePolicyChanges.approvalRequestId,
    })
    .from(signaturePolicyChanges)
    .innerJoin(users, eq(users.id, signaturePolicyChanges.createdBy))
    .where(
      and(
        eq(signaturePolicyChanges.orgId, s.actor.orgId),
        eq(signaturePolicyChanges.status, 'pending'),
      ),
    );
  return {
    current: await readSignaturePolicy(s),
    pending: pending ?? null,
    mayPropose: can(s, 'vault.policy.manage'),
    paperForms: await formsNeedingPaper(s),
  };
}

export async function proposeSignaturePolicy(
  s: ScopedSession,
  raw: PolicyInput,
): Promise<{ changeId: string; approvalRequestId: string }> {
  needOrgWide(s, 'vault.policy.manage');
  const me = userOf(s);
  const input = policyInput.parse(raw);
  if (!input.typed && !input.drawn) throw new ValidationError('errors.vault.needOnlineMethod');
  const current = await readSignaturePolicy(s);
  if (
    current.typed === input.typed &&
    current.drawn === input.drawn &&
    current.paper === input.paper
  ) {
    throw new ConflictError('errors.vault.noChange');
  }
  const [row] = await s.tx
    .insert(signaturePolicyChanges)
    .values({
      orgId: s.actor.orgId,
      typedAccepted: input.typed,
      drawnAccepted: input.drawn,
      paperAccepted: input.paper,
      reason: input.reason,
      createdBy: me,
      updatedBy: me,
    })
    // The open change is unique: a second proposal is refused, whichever checks ran first.
    .onConflictDoNothing()
    .returning({ id: signaturePolicyChanges.id });
  if (!row) throw new ConflictError('errors.vault.changeOpen');
  const methods = (['typed', 'drawn', 'paper'] as const).filter((m) => input[m]);
  await s.audit({
    action: 'vault.signature_policy.propose',
    entityType: POLICY_ENTITY,
    entityId: row.id,
    before: { ...current },
    after: { typed: input.typed, drawn: input.drawn, paper: input.paper },
    metadata: { reason: input.reason },
  });
  const approval = await submitForApproval(s, {
    entityType: POLICY_ENTITY,
    entityId: row.id,
    makerId: me,
    title: `Signature methods: ${methods.join(', ')} count`,
    facts: {},
  });
  await s.tx
    .update(signaturePolicyChanges)
    .set({ approvalRequestId: approval.id })
    .where(eq(signaturePolicyChanges.id, row.id));
  return { changeId: row.id, approvalRequestId: approval.id };
}

/** The approval's outcome, written on the change. */
export async function decidePolicyChange(
  trusted: ScopedSession,
  changeId: string,
  status: 'approved' | 'rejected' | 'withdrawn',
  decidedBy: string | null,
  now: Date = new Date(),
): Promise<void> {
  const [row] = await trusted.tx
    .update(signaturePolicyChanges)
    .set({ status, decidedBy, decidedAt: now })
    .where(
      and(
        eq(signaturePolicyChanges.orgId, trusted.actor.orgId),
        eq(signaturePolicyChanges.id, changeId),
        eq(signaturePolicyChanges.status, 'pending'),
      ),
    )
    .returning();
  if (!row) throw new ConflictError('errors.vault.alreadyDecided');
  await trusted.audit({
    action: `vault.signature_policy.${status}`,
    entityType: POLICY_ENTITY,
    entityId: changeId,
    after: { typed: row.typedAccepted, drawn: row.drawnAccepted, paper: row.paperAccepted },
    metadata: { decidedBy },
  });
}
