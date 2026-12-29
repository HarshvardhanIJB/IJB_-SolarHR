/*
 * The stages of a payroll run. Pure: the database guard in migration 0023 enforces the same moves.
 *
 *   draft ──send──▶ verifying ──verify──▶ approving ──approve──▶ approved ──lock──▶ locked ──pay──▶ paid
 *     ▲                │                      │                      │
 *     └────send back───┴──────────────────────┴──────────────────────┘
 *
 * Preparing, verifying and approving are three different people; whoever acts on one stage cannot act
 * on the next; the person who locks a run is not the person who approved it and not the one who
 * records its payment. The approval engine enforces that the maker never approves; these rules add the
 * ones the engine does not know.
 */

export const RUN_STATUSES = [
  'draft',
  'verifying',
  'approving',
  'approved',
  'locked',
  'paid',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_KINDS = ['regular', 'supplementary', 'off_cycle'] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const MOVES: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  draft: ['verifying', 'cancelled'],
  verifying: ['approving', 'draft'],
  approving: ['approved', 'draft'],
  approved: ['locked', 'draft'],
  locked: ['paid'],
  paid: [],
  cancelled: [],
};

export const canMove = (from: RunStatus, to: RunStatus): boolean => MOVES[from].includes(to);

/** The five stages the screen shows, in order. */
export const STAGES = ['draft', 'verify', 'approve', 'lock', 'pay'] as const;
export type Stage = (typeof STAGES)[number];

/** Which stage a status is in (the step the stage rail highlights) and whether that step is done. */
export function stageOf(status: RunStatus): { stage: Stage; index: number } {
  switch (status) {
    case 'draft':
    case 'cancelled':
      return { stage: 'draft', index: 0 };
    case 'verifying':
      return { stage: 'verify', index: 1 };
    case 'approving':
      return { stage: 'approve', index: 2 };
    case 'approved':
      return { stage: 'lock', index: 3 };
    case 'locked':
      return { stage: 'pay', index: 4 };
    case 'paid':
      return { stage: 'pay', index: 5 };
  }
}

/** Inputs, exclusions, holds, adjustments and compute may change only in draft. */
export const isEditable = (status: RunStatus): boolean => status === 'draft';
/** A locked or paid run never changes. */
export const isFrozen = (status: RunStatus): boolean => status === 'locked' || status === 'paid';
export const canRecompute = (status: RunStatus): boolean => status === 'draft';

/** Who has acted on a run so far. */
export interface StageActors {
  /** The person who sent the run for checking (the preparer). */
  preparedBy: string | null;
  verifiedBy: string | null;
  approvedBy: string | null;
  lockedBy: string | null;
  /**
   * WP-39 (additive): the sign-ins of the people this run pays after they left. None of them may
   * take the run through any stage: nobody approves their own payment.
   */
  paidAfterExit?: readonly string[];
}

export type StageRefusal =
  | 'errors.payrollRun.stage.notThisStage'
  | 'errors.payrollRun.stage.verifierIsPreparer'
  | 'errors.payrollRun.stage.approverActedBefore'
  | 'errors.payrollRun.stage.lockerIsApprover'
  | 'errors.payrollRun.stage.payerIsLocker'
  | 'errors.payrollRun.stage.ownPayment';

/**
 * Whether `actor` may take the run through `action` given who acted before. Returns null when
 * allowed, otherwise the translation key of the reason.
 */
export function refuseActor(
  action: 'send' | 'verify' | 'approve' | 'lock' | 'pay',
  actor: string,
  who: StageActors,
): StageRefusal | null {
  if (who.paidAfterExit?.includes(actor)) return 'errors.payrollRun.stage.ownPayment';
  switch (action) {
    case 'verify':
      return actor === who.preparedBy ? 'errors.payrollRun.stage.verifierIsPreparer' : null;
    case 'approve':
      return actor === who.preparedBy || actor === who.verifiedBy
        ? 'errors.payrollRun.stage.approverActedBefore'
        : null;
    case 'lock':
      return actor === who.approvedBy ? 'errors.payrollRun.stage.lockerIsApprover' : null;
    case 'pay':
      return actor === who.lockedBy ? 'errors.payrollRun.stage.payerIsLocker' : null;
    case 'send':
      return null;
  }
}

/** The status a run must be in for each action. */
export const REQUIRED_STATUS: Readonly<
  Record<'send' | 'verify' | 'approve' | 'lock' | 'pay', RunStatus>
> = {
  send: 'draft',
  verify: 'verifying',
  approve: 'approving',
  lock: 'approved',
  pay: 'locked',
};

/** Statuses in which a person's hold or adjustment still counts as "pending" work for the preparer. */
export const WORKING_STATUSES: readonly RunStatus[] = ['draft'];

/** Why a run is stale: stable keys the screen turns into words. */
export type StaleReason =
  | 'snapshot_changed'
  | 'period_reopened'
  | 'adjustment_changed'
  | 'hold_changed'
  | 'pay_changed'
  | 'source_changed'
  | 'declaration_changed'
  | 'absence_changed'
  | 'people_changed'
  | 'policy_changed'
  | 'supplementary_rule_changed'
  | 'left_out_since';
