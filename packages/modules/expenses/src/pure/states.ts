import type { ClaimKind, ClaimStatus } from '../constants';

/*
 * Who may take the next step of a claim. The same rules are enforced by the database
 * (`expense_claims_guard`); this is the readable form the services use to refuse early and the
 * screens use to hide a button.
 */

export type Step = 'verify' | 'approve' | 'pay';

export interface Actors {
  claimantUserId: string | null;
  verifierId: string | null;
  approverId: string | null;
  kind: ClaimKind;
}

/** A reason code when `actor` may not take `step` on this claim, else null. */
export function refuseActor(step: Step, actor: string, claim: Actors): string | null {
  if (claim.claimantUserId && actor === claim.claimantUserId) {
    return `errors.expenses.own.${step}`;
  }
  if (step === 'approve' && claim.kind === 'regular' && claim.verifierId === actor) {
    return 'errors.expenses.verifierApproves';
  }
  if (step === 'pay' && claim.approverId === actor) return 'errors.expenses.approverPays';
  return null;
}

/** The claimant may edit and submit in these statuses. */
export const EDITABLE: readonly ClaimStatus[] = ['draft', 'sent_back'];
export const IN_PROGRESS: readonly ClaimStatus[] = ['submitted', 'verified', 'approved'];
/** Statuses whose bills count towards the person's day and month totals. */
export const COUNTED: readonly ClaimStatus[] = ['submitted', 'verified', 'approved', 'paid'];

export function nextStepOf(status: ClaimStatus, kind: ClaimKind): string | null {
  switch (status) {
    case 'draft':
    case 'sent_back':
      return 'claimant';
    case 'submitted':
      return kind === 'emergency' ? 'approver' : 'verifier';
    case 'verified':
      return 'approver';
    case 'approved':
      return 'payer';
    default:
      return null;
  }
}
