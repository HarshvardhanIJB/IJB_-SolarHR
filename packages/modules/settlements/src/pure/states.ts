import type { BonusRunStatus, SettlementStatus } from '../constants';

/*
 * The stages of a settlement (pure; migration 0029 enforces the same moves):
 *
 *   draft ──send──▶ verifying ──verify──▶ verified ──approve──▶ approved ──run paid──▶ paid
 *     ▲                 │                     │                    │
 *     └─────send back───┴─────────────────────┘◀────reopen─────────┘   draft ──cancel──▶ cancelled
 *
 * The preparer (who sends it), the verifier and the approver are three different people and none
 * of them is the leaver. Figures change only in draft; an approved settlement is paid by the payroll
 * run that carries it.
 */

export const SETTLEMENT_MOVES: Readonly<Record<SettlementStatus, readonly SettlementStatus[]>> = {
  draft: ['verifying', 'cancelled'],
  verifying: ['verified', 'draft'],
  verified: ['approved', 'draft'],
  // Reopened (with a reason) when the payout run disagrees with the approved figures.
  approved: ['paid', 'draft'],
  paid: [],
  cancelled: [],
};

export const canMove = (from: SettlementStatus, to: SettlementStatus): boolean =>
  SETTLEMENT_MOVES[from].includes(to);

/** The four steps the stage bar shows. */
export const SETTLEMENT_STAGES = ['draft', 'verify', 'approve', 'pay'] as const;
export type SettlementStage = (typeof SETTLEMENT_STAGES)[number];

export function stageIndex(status: SettlementStatus): number {
  switch (status) {
    case 'draft':
    case 'cancelled':
      return 0;
    case 'verifying':
      return 1;
    case 'verified':
      return 2;
    case 'approved':
      return 3;
    case 'paid':
      return 4;
  }
}

export interface SettlementActors {
  personUserId: string | null;
  preparedBy: string | null;
  verifiedBy: string | null;
}

export type ActorRefusal =
  | 'errors.settlements.ownSettlement'
  | 'errors.settlements.verifierIsPreparer'
  | 'errors.settlements.approverActedBefore';

/** Whether `actor` may take the action given who acted before; null when allowed. */
export function refuseActor(
  action: 'prepare' | 'verify' | 'approve',
  actor: string,
  who: SettlementActors,
): ActorRefusal | null {
  if (who.personUserId && actor === who.personUserId) return 'errors.settlements.ownSettlement';
  if (action === 'verify' && actor === who.preparedBy)
    return 'errors.settlements.verifierIsPreparer';
  if (action === 'approve' && (actor === who.preparedBy || actor === who.verifiedBy))
    return 'errors.settlements.approverActedBefore';
  return null;
}

/** Who acts next on a settlement: the action and the permission it needs (null when nobody). */
export function nextAction(
  status: SettlementStatus,
  onHold: boolean,
): { action: 'prepare' | 'verify' | 'approve' | 'pay'; permission: string } | null {
  switch (status) {
    case 'draft':
      return { action: 'prepare', permission: 'settlements.settlement.prepare' };
    case 'verifying':
      return { action: 'verify', permission: 'settlements.settlement.verify' };
    case 'verified':
      return { action: 'approve', permission: 'settlements.settlement.approve' };
    case 'approved':
      return onHold ? null : { action: 'pay', permission: 'payroll.run.prepare' };
    default:
      return null;
  }
}

export type DeadlineState = 'due' | 'due_today' | 'overdue' | 'paid_on_time' | 'paid_late' | 'none';

/** Where a settlement stands against its deadline on `today`. */
export function deadlineState(
  input: { status: SettlementStatus; dueOn: string | null; paidOn: string | null },
  today: string,
): DeadlineState {
  if (input.status === 'cancelled' || !input.dueOn) return 'none';
  if (input.status === 'paid')
    return input.paidOn && input.paidOn <= input.dueOn ? 'paid_on_time' : 'paid_late';
  if (today > input.dueOn) return 'overdue';
  if (today === input.dueOn) return 'due_today';
  return 'due';
}

export const BONUS_MOVES: Readonly<Record<BonusRunStatus, readonly BonusRunStatus[]>> = {
  draft: ['approving', 'cancelled'],
  approving: ['approved', 'draft'],
  approved: ['paid'],
  paid: [],
  cancelled: [],
};

/** Why a draft settlement no longer matches the facts (stable keys the screen turns into words). */
export type StaleReason =
  | 'pay_changed'
  | 'leave_changed'
  | 'policy_changed'
  | 'held_changed'
  | 'bonus_changed'
  | 'assets_changed';

/**
 * Whether figures that are stale for a reason are stopped at verification and approval. Keyed by
 * the reasons, so one cannot be added without choosing. (Sending a draft refuses every reason.)
 */
export const STALE_STOPS_APPROVAL: Readonly<Record<StaleReason, boolean>> = {
  pay_changed: true,
  leave_changed: true,
  policy_changed: true,
  held_changed: true,
  bonus_changed: true,
  // An asset recovery approved after the figures were sent does not stop them: the late-recovery
  // record takes it from the paid settlement (WP-54).
  assets_changed: false,
};

export interface SettlementFingerprint {
  v: 1;
  pay: string;
  /** `pay` without the declared tax set-up (absent in figures computed before it existed). */
  payOpen?: string | undefined;
  /** Set on a current reading by someone who may not read the declaration: compare `payOpen`. */
  declarationUnread?: boolean | undefined;
  leave: string;
  policy: string;
  held: string;
  bonus: string;
  /**
   * The approved asset-register recoveries (WP-54): absent when there are none, so a fingerprint
   * stored before this part existed is not stale for a person with nothing to recover.
   */
  assets?: string | undefined;
}

export function staleReasons(
  stored: SettlementFingerprint | null,
  current: SettlementFingerprint,
): StaleReason[] {
  if (!stored) return [];
  const out: StaleReason[] = [];
  // Who may not read the declaration cannot tell whether it changed, and must not see every
  // settlement with one as changed: the rest of the pay is compared for them.
  const open = current.declarationUnread && stored.payOpen !== undefined;
  if (open ? stored.payOpen !== current.payOpen : stored.pay !== current.pay)
    out.push('pay_changed');
  if (stored.leave !== current.leave) out.push('leave_changed');
  if (stored.policy !== current.policy) out.push('policy_changed');
  if (stored.held !== current.held) out.push('held_changed');
  if (stored.bonus !== current.bonus) out.push('bonus_changed');
  if ((stored.assets ?? null) !== (current.assets ?? null)) out.push('assets_changed');
  return out;
}
