import { ConflictError } from '@solarhr/core';

/*
 * The life of a requisition (REC-01). Pure: the service applies a transition only if it is listed
 * here, so the rules are in one place and tested without a database.
 *
 *   draft ──submit──▶ submitted ──approve──▶ approved ──fill──▶ filled
 *     ▲                  │  │                 │  ▲ │
 *     └─send back/withdraw  └─reject─▶ rejected  hold resume └─close─▶ closed
 *     draft/approved/on_hold ──cancel──▶ cancelled
 */

export const requisitionStates = [
  'draft',
  'submitted',
  'approved',
  'rejected',
  'on_hold',
  'cancelled',
  'filled',
  'closed',
] as const;
export type RequisitionState = (typeof requisitionStates)[number];

/** States in which a requisition still occupies its seat: only one per seat may be open. */
export const OPEN_STATES: readonly RequisitionState[] = [
  'draft',
  'submitted',
  'approved',
  'on_hold',
];

export const requisitionActions = [
  'submit',
  'withdraw',
  'approve',
  'reject',
  'send_back',
  'hold',
  'resume',
  'cancel',
  'close',
  'fill',
] as const;
export type RequisitionAction = (typeof requisitionActions)[number];

const transitions: Record<RequisitionAction, { from: RequisitionState[]; to: RequisitionState }> = {
  submit: { from: ['draft'], to: 'submitted' },
  withdraw: { from: ['submitted'], to: 'draft' },
  approve: { from: ['submitted'], to: 'approved' },
  reject: { from: ['submitted'], to: 'rejected' },
  send_back: { from: ['submitted'], to: 'draft' },
  hold: { from: ['approved'], to: 'on_hold' },
  resume: { from: ['on_hold'], to: 'approved' },
  cancel: { from: ['draft', 'approved', 'on_hold'], to: 'cancelled' },
  close: { from: ['approved', 'on_hold'], to: 'closed' },
  fill: { from: ['approved'], to: 'filled' },
};

export function canTransition(state: RequisitionState, action: RequisitionAction): boolean {
  return transitions[action].from.includes(state);
}

/** The state after `action`, or a ConflictError when the action is not allowed from `state`. */
export function nextState(state: RequisitionState, action: RequisitionAction): RequisitionState {
  if (!canTransition(state, action)) {
    throw new ConflictError('errors.recruitment.requisition.badTransition');
  }
  return transitions[action].to;
}

/** Actions a person with the right permissions could take on a requisition in `state`. */
export function actionsFrom(state: RequisitionState): RequisitionAction[] {
  return requisitionActions.filter((action) => canTransition(state, action));
}

/** Terminal states: nothing more happens to the requisition. */
export const isFinal = (state: RequisitionState) =>
  state === 'rejected' || state === 'cancelled' || state === 'filled' || state === 'closed';

/** The opening of a requisition closes when the requisition reaches one of these. */
export const CLOSES_OPENING: readonly RequisitionAction[] = ['fill', 'cancel', 'close'];
