/*
 * The bonus claim rules as pure decisions (review 3 of WP-37). `claims.ts`, the `bonus` payroll
 * source and the "Not yet paid" view call these with what they read; the pure state machine test
 * (`claims-model.test.ts`) drives the same functions through random sequences of events.
 */

export type ClaimRef = { kind: 'run'; id: string } | { kind: 'settlement'; id: string };

export const sameClaim = (a: ClaimRef | null, b: ClaimRef | null): boolean =>
  !!a && !!b && a.kind === b.kind && a.id === b.id;

/** Whether a claim's holder is still committed to paying the row. */
export function claimIsLive(
  holder:
    | { kind: 'settlement'; status: string }
    | { kind: 'run'; runStatus: string; personState: string }
    | null,
): boolean {
  if (!holder) return false;
  if (holder.kind === 'settlement') return holder.status !== 'cancelled';
  return holder.runStatus !== 'cancelled' && holder.personState !== 'excluded';
}

export type ClaimStep =
  /** Already this claimant's: carry it. */
  | 'carry'
  /** Someone else's live claim, or not this claimant's to take: leave it. */
  | 'skip'
  /** Unclaimed and this claimant's to take. */
  | 'take'
  /** Its holder has ended: release that claim, then take it. */
  | 'release_and_take';

/**
 * What a claimant does with a row. `should` is `bonusPayer`'s answer (the settlement that should
 * take it, or null for payroll); `payrollMayTake` is whether this run person may take it at all
 * (`runMayTake`).
 */
export function claimStep(input: {
  current: ClaimRef | null;
  currentLive: boolean;
  me: ClaimRef;
  should: string | null;
  payrollMayTake: boolean;
}): ClaimStep {
  if (sameClaim(input.current, input.me)) return 'carry';
  if (input.current && input.currentLive) return 'skip';
  const mine =
    input.me.kind === 'settlement'
      ? input.should === input.me.id
      : input.should === null && input.payrollMayTake;
  if (!mine) return 'skip';
  return input.current ? 'release_and_take' : 'take';
}

/**
 * Which bonus rows a person in a payroll run may take: the regular run, and people the regular run
 * left out (computed in full in a supplementary run), take the pay month's rows; someone added to a
 * supplementary run for one-off payments takes any of their rows nobody else has claimed.
 */
export function runMayTake(input: {
  runKind: 'regular' | 'supplementary' | 'off_cycle';
  mode: string;
  runMonth: string;
  payMonth: string;
}): boolean {
  if (input.runKind === 'off_cycle') return false;
  if (input.runKind === 'regular' || input.mode === 'full')
    return input.payMonth === input.runMonth;
  return input.runKind === 'supplementary' && input.mode === 'one_off';
}

export type UnpaidActionCode =
  'compute_settlement' | 'reopen_settlement' | 'pay_month_run' | 'supplementary_run';

/** The one action that gets an unclaimed row paid. */
export function unpaidAction(input: {
  /** The stage of the settlement that should take it, or null when payroll should. */
  shouldSettlementStatus: string | null;
  /** The pay month's regular run is locked or paid with the person in it. */
  pastPayMonth: boolean;
}): UnpaidActionCode {
  if (input.shouldSettlementStatus !== null)
    return input.shouldSettlementStatus === 'draft' ? 'compute_settlement' : 'reopen_settlement';
  return input.pastPayMonth ? 'supplementary_run' : 'pay_month_run';
}
