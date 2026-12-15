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

/**
 * What gets an unclaimed row paid, only when the code accepts it for that person now:
 * compute_settlement: their draft settlement takes it when computed again;
 * reopen_settlement: send the settlement back (verifying, verified) or reopen it (approved), compute;
 * include_in_pay_month_run: they are excluded from the pay month's regular run: put them back
 *   (send the run back first if it has gone on) and compute it;
 * pay_month_run: the pay month's regular run takes it when it computes them;
 * supplementary_run: the pay month's regular run is locked: add them to a supplementary run;
 * after_exit_start_run (WP-39): they left before the pay month: start a supplementary run of the
 *   pay month for the pay group that last paid them and add them as a former employee;
 * after_exit_add_to_run (WP-39): the same, to the draft supplementary run of that group and month;
 * after_exit_compute_run (WP-39): they are in that draft run already: compute it;
 * after_exit_include_again (WP-39): they are in that draft run but excluded: include them again.
 */
export type UnpaidActionCode =
  | 'compute_settlement'
  | 'reopen_settlement'
  | 'include_in_pay_month_run'
  | 'pay_month_run'
  | 'supplementary_run'
  | 'after_exit_start_run'
  | 'after_exit_add_to_run'
  | 'after_exit_compute_run'
  | 'after_exit_include_again';

/**
 * Why nothing the user can do now gets it paid:
 * settlement_blocked: their draft settlement's last compute was not ok (a problem, or a result the
 *   engine blocked): it takes no bonus while it is;
 * settlement_run_locked: a locked run pays their approved settlement without it; it cannot reopen;
 * no_pay_group: employed in the pay month, but no pay group of the legal entity includes them, so
 *   no run of that month will (add them to a pay group, or change its narrowing);
 * after_exit_no_pay_group (WP-39): they left before the pay month, and the pay group that last
 *   paid them is inactive or has no settings for the month (or payroll never paid them);
 * after_exit_month_open (WP-39): they left before the pay month; a supplementary run of that
 *   month can be made once the month's regular run of their pay group is locked;
 * after_exit_not_through_payroll (WP-39): their dues are not paid through payroll after they left
 *   (decided: those of someone who has died go to a nominee or heirs outside payroll).
 */
export type UnpaidCannotCode =
  | 'settlement_blocked'
  | 'settlement_run_locked'
  | 'no_pay_group'
  | 'after_exit_no_pay_group'
  | 'after_exit_month_open'
  | 'after_exit_not_through_payroll';

export type UnpaidNext =
  { action: UnpaidActionCode; cannot: null } | { action: null; cannot: UnpaidCannotCode };

const act = (action: UnpaidActionCode): UnpaidNext => ({ action, cannot: null });
const cannot = (code: UnpaidCannotCode): UnpaidNext => ({ action: null, cannot: code });

/** The one thing that gets an unclaimed row paid, or why nothing can now (review 4, F3). */
export function unpaidNext(input: {
  /** The settlement `bonusPayer` gives the row to, or null when payroll should take it. */
  should: null | {
    status: string;
    /** A draft whose last compute was not ok (problems, a failure, or a blocked result). */
    blocked: boolean;
    /** Approved and carried by a locked run (`reopenSettlement` refuses `runLocked`). */
    runLocked: boolean;
  };
  /** Employed in the bonus run's legal entity at some point of its pay month. */
  employedInPayMonth: boolean;
  /** A pay group of that legal entity includes them in the pay month (a run of it would). */
  inPayGroup: boolean;
  /**
   * The pay month's regular run of their pay group, if created (not cancelled): its status and
   * their state in it (`absent` when it has no row for them yet).
   */
  payMonthRun: null | { status: string; personState: string };
  /**
   * WP-39, for someone not employed in the pay month: the pay group whose supplementary run of the
   * pay month would pay them after exit (null when none can), whether that group's regular run of
   * the month is locked, and its draft supplementary run of the month, if one is open.
   */
  afterExit?: null | {
    payGroupId: string | null;
    monthLocked: boolean;
    draftRunId: string | null;
    /** Their state in that draft run (`absent` when it has no row for them). */
    draftPersonState?: 'absent' | 'included' | 'excluded';
    /** Their dues are not paid through payroll after they left (a death). */
    notThroughPayroll?: boolean;
  };
}): UnpaidNext {
  const s = input.should;
  if (s) {
    if (s.status === 'draft')
      return s.blocked ? cannot('settlement_blocked') : act('compute_settlement');
    if (s.status === 'approved' && s.runLocked) return cannot('settlement_run_locked');
    return act('reopen_settlement');
  }
  if (!input.employedInPayMonth) {
    const after = input.afterExit;
    if (after?.notThroughPayroll) return cannot('after_exit_not_through_payroll');
    if (!after?.payGroupId) return cannot('after_exit_no_pay_group');
    if (after.draftRunId) {
      // Already in it: adding does nothing; say what does (review of 7171b89).
      if (after.draftPersonState === 'included') return act('after_exit_compute_run');
      if (after.draftPersonState === 'excluded') return act('after_exit_include_again');
      return act('after_exit_add_to_run');
    }
    if (!after.monthLocked) return cannot('after_exit_month_open');
    return act('after_exit_start_run');
  }
  if (!input.inPayGroup) return cannot('no_pay_group');
  const run = input.payMonthRun;
  if (run && (run.status === 'locked' || run.status === 'paid')) return act('supplementary_run');
  if (run && run.status !== 'cancelled' && run.personState === 'excluded')
    return act('include_in_pay_month_run');
  return act('pay_month_run');
}
