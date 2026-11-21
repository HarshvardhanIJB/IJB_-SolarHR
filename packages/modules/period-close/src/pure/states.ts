/*
 * States of an attendance period and the moves between them.
 *
 *   open          the period is running, or nobody has started verifying it yet
 *   verification  levels are confirming their people (a sign-off may have gone stale)
 *   ready         every level is confirmed and nothing is stale: HR may prepare the close
 *   closed        frozen: attendance and leave cannot change these days; a snapshot exists
 *   reopened      closed once, opened again with approval (a new snapshot version follows)
 */

export const PERIOD_STATUSES = ['open', 'verification', 'ready', 'closed', 'reopened'] as const;
export type PeriodStatus = (typeof PERIOD_STATUSES)[number];

export type PeriodEvent =
  | 'start_verification'
  | 'all_confirmed'
  | 'confirmation_lost'
  | 'close'
  | 'reopen';

const MOVES: Record<PeriodStatus, Partial<Record<PeriodEvent, PeriodStatus>>> = {
  open: { start_verification: 'verification' },
  verification: { all_confirmed: 'ready' },
  ready: { confirmation_lost: 'verification', close: 'closed' },
  closed: { reopen: 'reopened' },
  reopened: { start_verification: 'verification', all_confirmed: 'ready', close: 'closed' },
};

export function canMove(status: PeriodStatus, event: PeriodEvent): boolean {
  return MOVES[status][event] !== undefined;
}

export function nextStatus(status: PeriodStatus, event: PeriodEvent): PeriodStatus {
  const next = MOVES[status][event];
  if (!next) throw new Error(`A ${status} period cannot take "${event}".`);
  return next;
}

/** Signing is possible once verification has started (or after a reopen) and until the period is closed. */
export const isVerifying = (status: PeriodStatus): boolean =>
  status === 'verification' || status === 'ready' || status === 'reopened';

export const isFrozen = (status: PeriodStatus): boolean => status === 'closed';

/**
 * What a verifying period is, given what is true now: ready when every person is confirmed and
 * nothing is stale, otherwise still in verification (a reopened period keeps its name until it is
 * ready again). Other states are returned unchanged.
 */
export function settleStatus(status: PeriodStatus, allConfirmed: boolean): PeriodStatus {
  if (status === 'verification') return allConfirmed ? 'ready' : 'verification';
  if (status === 'ready') return allConfirmed ? 'ready' : 'verification';
  if (status === 'reopened') return allConfirmed ? 'ready' : 'reopened';
  return status;
}
