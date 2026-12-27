import { and, desc, eq } from '@solarhr/db/orm';
import { signaturePolicyChanges } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { ValidationError } from '../errors';

/*
 * Which signature methods this company counts. Changing it is the vault module's job (proposed by
 * one user, approved by another); taking a signature asks here. Only new signatures are asked:
 * one already given stands whatever the policy says later.
 */

export type SignatureMethodKind = 'typed' | 'drawn' | 'paper';

export interface SignaturePolicy {
  typed: boolean;
  drawn: boolean;
  paper: boolean;
}

/** With no approved change every method counts. */
export const OPEN_SIGNATURE_POLICY: SignaturePolicy = { typed: true, drawn: true, paper: true };

export async function readSignaturePolicy(s: ScopedSession): Promise<SignaturePolicy> {
  const [row] = await s.tx
    .select({
      typed: signaturePolicyChanges.typedAccepted,
      drawn: signaturePolicyChanges.drawnAccepted,
      paper: signaturePolicyChanges.paperAccepted,
    })
    .from(signaturePolicyChanges)
    .where(
      and(
        eq(signaturePolicyChanges.orgId, s.actor.orgId),
        eq(signaturePolicyChanges.status, 'approved'),
      ),
    )
    .orderBy(desc(signaturePolicyChanges.decidedAt), desc(signaturePolicyChanges.createdAt))
    .limit(1);
  return row ?? OPEN_SIGNATURE_POLICY;
}

const REFUSALS: Record<SignatureMethodKind, string> = {
  typed: 'errors.esign.typedRefused',
  drawn: 'errors.esign.drawnRefused',
  paper: 'errors.esign.paperRefused',
};

/** Refuses a method the company does not count, with words that say what to do instead. */
export async function assertSignatureMethodAccepted(
  s: ScopedSession,
  method: SignatureMethodKind,
): Promise<void> {
  if (!(await readSignaturePolicy(s))[method]) throw new ValidationError(REFUSALS[method]);
}
