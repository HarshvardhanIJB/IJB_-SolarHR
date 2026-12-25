/*
 * The life of an offer (OFR-06). Pure: the services apply a transition only if it is listed here,
 * so the rules sit in one place and are tested without a database. The same file holds the
 * exception rules (band and budget), the comparison of two versions, and the timing of expiry and
 * reminders. Nothing here touches a database, the network or a clock: dates come in as arguments.
 *
 *   draft ─submit─▶ pending_approval ─approve─▶ approved ─send─▶ sent ─accept─▶ accepted ─┐
 *     ▲                 │ │ │                                      │ │ │                    │
 *     └─send back/withdraw │ └─reject─▶ rejected ─new version─▶ draft │ │ └─decline─▶ declined   request
 *                          │                                          │ └─ask for a revision ─▶ revision_requested   withdrawal
 *                          └──────────────────────────────  expire ───┘                                              ▼
 *     any state before accepted ─withdraw─▶ withdrawn            accepted ◀─reject─ withdrawal_pending ─approve─▶ withdrawn
 *
 *   accepted ─the person did not join─▶ did_not_join ─undone by a second user─▶ accepted
 */

export const OFFER_STATES = [
  'draft',
  'pending_approval',
  'rejected',
  'approved',
  'sent',
  'revision_requested',
  'accepted',
  'declined',
  'expired',
  'withdrawal_pending',
  'withdrawn',
  'did_not_join',
] as const;
export type OfferState = (typeof OFFER_STATES)[number];

export const OFFER_ACTIONS = [
  'submit',
  'approve',
  'send_back',
  'reject',
  'withdraw_request',
  'send',
  'accept',
  'decline',
  'request_revision',
  'expire',
  'new_version',
  'withdraw',
  'request_withdrawal',
  'approve_withdrawal',
  'reject_withdrawal',
  'mark_did_not_join',
  'undo_did_not_join',
] as const;
export type OfferAction = (typeof OFFER_ACTIONS)[number];

const transitions: Record<OfferAction, { from: OfferState[]; to: OfferState }> = {
  submit: { from: ['draft'], to: 'pending_approval' },
  approve: { from: ['pending_approval'], to: 'approved' },
  send_back: { from: ['pending_approval'], to: 'draft' },
  reject: { from: ['pending_approval'], to: 'rejected' },
  // The person who proposed it takes the request back out of approval.
  withdraw_request: { from: ['pending_approval'], to: 'draft' },
  send: { from: ['approved'], to: 'sent' },
  accept: { from: ['sent'], to: 'accepted' },
  decline: { from: ['sent'], to: 'declined' },
  request_revision: { from: ['sent'], to: 'revision_requested' },
  expire: { from: ['sent', 'revision_requested'], to: 'expired' },
  // A changed proposal is a new version: it starts again as a draft.
  new_version: { from: ['rejected', 'revision_requested', 'expired'], to: 'draft' },
  // Withdrawing needs no approval until the candidate has accepted. A proposal in approval is taken
  // back first (it returns to draft), then withdrawn.
  withdraw: {
    from: ['draft', 'rejected', 'approved', 'sent', 'revision_requested', 'expired'],
    to: 'withdrawn',
  },
  request_withdrawal: { from: ['accepted'], to: 'withdrawal_pending' },
  approve_withdrawal: { from: ['withdrawal_pending'], to: 'withdrawn' },
  // The offer stays what it was: accepted.
  reject_withdrawal: { from: ['withdrawal_pending'], to: 'accepted' },
  mark_did_not_join: { from: ['accepted'], to: 'did_not_join' },
  undo_did_not_join: { from: ['did_not_join'], to: 'accepted' },
};

export function canTransition(state: OfferState, action: OfferAction): boolean {
  return transitions[action].from.includes(state);
}

/** The state an action leads to, or null when the action is not allowed from `state`. */
export function nextState(state: OfferState, action: OfferAction): OfferState | null {
  const rule = transitions[action];
  if (!rule.from.includes(state)) return null;
  return rule.to;
}

export function actionsFrom(state: OfferState): OfferAction[] {
  return OFFER_ACTIONS.filter((a) => canTransition(state, a));
}

/** States in which the proposal can still be edited (a draft, or a new version can be started). */
export const EDITABLE_STATES: readonly OfferState[] = [
  'draft',
  'rejected',
  'revision_requested',
  'expired',
];

/** States in which the candidate can see the offer (it has been sent at least once). */
export const CANDIDATE_VISIBLE_STATES: readonly OfferState[] = [
  'sent',
  'revision_requested',
  'accepted',
  'declined',
  'expired',
  'withdrawal_pending',
  'withdrawn',
  'did_not_join',
];

/** The offer is finished: nothing more happens to it. */
export const CLOSED_STATES: readonly OfferState[] = ['declined', 'withdrawn', 'did_not_join'];

export const OFFER_VERSION_STATUSES = [
  'draft',
  'pending',
  'approved',
  'returned',
  'rejected',
  'superseded',
] as const;
export type OfferVersionStatus = (typeof OFFER_VERSION_STATUSES)[number];

// ---------------------------------------------------------------------------- exceptions

export type RangeState = 'none' | 'below' | 'within' | 'above';

export interface PaiseRange {
  minPaise: bigint;
  maxPaise: bigint;
}

/** Where an annual amount sits against a band: `none` when there is no band. */
export function classifyBand(paise: bigint, band: PaiseRange | null): RangeState {
  if (!band) return 'none';
  if (paise < band.minPaise) return 'below';
  if (paise > band.maxPaise) return 'above';
  return 'within';
}

/**
 * Where an annual amount sits against a requisition's declared budget. The same reading the
 * requisition's band check uses: a minimum of 0 means "no minimum declared", the maximum is always
 * judged. No range at all is `none`.
 */
export function classifyBudget(paise: bigint, budget: PaiseRange | null): RangeState {
  if (!budget) return 'none';
  if (budget.minPaise > 0n && paise < budget.minPaise) return 'below';
  if (paise > budget.maxPaise) return 'above';
  return 'within';
}

export interface ExceptionFlags {
  /** Outside the grade's band, in either direction. */
  bandException: boolean;
  /** Outside the requisition's budget range. */
  budgetException: boolean;
}

export function exceptionFlags(input: {
  bandState: RangeState;
  budgetState: RangeState;
}): ExceptionFlags {
  return {
    bandException: input.bandState === 'below' || input.bandState === 'above',
    budgetException: input.budgetState === 'below' || input.budgetState === 'above',
  };
}

export const EXCEPTION_REASON_MIN = 10;
export const EXCEPTION_REASON_MAX = 300;

export type SubmitProblem =
  | 'wage_rule'
  | 'exception_reason_required'
  | 'no_structure'
  | 'no_location'
  | 'joining_in_past'
  | 'validity_in_past'
  | 'validity_after_joining'
  | 'validity_too_long'
  | 'wording_figures';

/**
 * What stops a proposal from being submitted. A proposal that fails the wage rule can never be
 * submitted; outside the band or the budget it can, with a written reason.
 */
export function submitProblems(input: {
  wageOk: boolean;
  hasStructure: boolean;
  /** The place of work is chosen: the letter, the statutory state and the candidate's page need it. */
  hasLocation: boolean;
  flags: ExceptionFlags;
  reason: string | null | undefined;
  joiningDate: string;
  validUntil: string;
  today: string;
  /** The company's longest validity in days; left out or null, there is none. */
  maxValidityDays?: number | null | undefined;
  /** Figures in the reworded letter that disagree with the proposal. */
  refusedFigures?: number | undefined;
}): SubmitProblem[] {
  const problems: SubmitProblem[] = [];
  if (!input.hasStructure) problems.push('no_structure');
  if (!input.hasLocation) problems.push('no_location');
  if (!input.wageOk) problems.push('wage_rule');
  const reason = (input.reason ?? '').trim();
  if (
    (input.flags.bandException || input.flags.budgetException) &&
    (reason.length < EXCEPTION_REASON_MIN || reason.length > EXCEPTION_REASON_MAX)
  ) {
    problems.push('exception_reason_required');
  }
  if (input.joiningDate < input.today) problems.push('joining_in_past');
  if (input.validUntil < input.today) problems.push('validity_in_past');
  if (input.validUntil > input.joiningDate) problems.push('validity_after_joining');
  if (input.maxValidityDays && input.validUntil > addDays(input.today, input.maxValidityDays))
    problems.push('validity_too_long');
  if (input.refusedFigures) problems.push('wording_figures');
  return problems;
}

// ----------------------------------------------------------------------------- versions

export interface VersionContent {
  annualPayPaise: bigint;
  currentPayPaise: bigint | null;
  structureVersionId: string;
  joiningDate: string;
  validUntil: string;
  locationId: string | null;
  bandException: boolean;
  budgetException: boolean;
  /** The reworded body, or null for the standard letter. */
  wording?: string | null | undefined;
}

export interface OfferChangeEntry {
  field: string;
  direction?: 'up' | 'down';
  from?: string | null;
  to?: string | null;
}

const dir = (before: bigint | null, after: bigint | null): 'up' | 'down' | null => {
  if (before === null || after === null || before === after) return null;
  return after > before ? 'up' : 'down';
};

/**
 * What changed from one version to the next, as a list a person can read. Pay fields say which way
 * they moved and never carry the amounts; the rest show before and after.
 */
export function diffVersions(
  before: VersionContent | null,
  after: VersionContent,
  labels: { location: (id: string | null) => string | null; structure: (id: string) => string },
): OfferChangeEntry[] {
  if (!before) return [];
  const out: OfferChangeEntry[] = [];
  const pay = dir(before.annualPayPaise, after.annualPayPaise);
  if (pay) out.push({ field: 'annualPay', direction: pay });
  if (before.currentPayPaise !== after.currentPayPaise) {
    const d = dir(before.currentPayPaise, after.currentPayPaise);
    out.push({ field: 'currentPay', ...(d ? { direction: d } : {}) });
  }
  if (before.structureVersionId !== after.structureVersionId) {
    out.push({
      field: 'structure',
      from: labels.structure(before.structureVersionId),
      to: labels.structure(after.structureVersionId),
    });
  }
  if (before.joiningDate !== after.joiningDate) {
    out.push({ field: 'joiningDate', from: before.joiningDate, to: after.joiningDate });
  }
  if (before.validUntil !== after.validUntil) {
    out.push({ field: 'validUntil', from: before.validUntil, to: after.validUntil });
  }
  if (before.locationId !== after.locationId) {
    out.push({
      field: 'location',
      from: labels.location(before.locationId),
      to: labels.location(after.locationId),
    });
  }
  if (
    before.bandException !== after.bandException ||
    before.budgetException !== after.budgetException
  ) {
    out.push({
      field: 'exception',
      from: exceptionWord(before),
      to: exceptionWord(after),
    });
  }
  // Only that it changed: the words are compared on their own screen.
  if ((before.wording ?? null) !== (after.wording ?? null)) out.push({ field: 'wording' });
  return out;
}

function exceptionWord(v: Pick<VersionContent, 'bandException' | 'budgetException'>): string {
  const parts = [v.bandException ? 'band' : null, v.budgetException ? 'budget' : null].filter(
    Boolean,
  );
  return parts.length === 0 ? 'none' : parts.join('+');
}

// ------------------------------------------------------------------------- dates and timing

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: string): boolean {
  return ISO.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The date an offer is open until: an approved extension moves it past the approved one. */
export const validUntilOf = (v: { validUntil: string; extendedUntil?: string | null }): string =>
  v.extendedUntil ?? v.validUntil;

/** An offer is valid through its validity date; it expires the day after. */
export function isExpired(validUntil: string, today: string): boolean {
  return today > validUntil;
}

export interface ReminderPlan {
  /** The lead time to send a reminder for now, or null when nothing is due. */
  send: number | null;
  /** Every lead time reached that has not been handled yet (the send, plus any skipped). */
  handle: number[];
}

/**
 * Reminders before expiry. `leads` are days before the validity date (from data), `handled` the
 * lead times already dealt with for this version. When a run is late and several lead times have
 * been reached, one reminder goes (for the tightest) and the rest are marked handled, so a person
 * is never sent three reminders at once, and a second run sends nothing.
 */
export function remindersDue(input: {
  validUntil: string;
  today: string;
  leads: readonly number[];
  handled: readonly number[];
}): ReminderPlan {
  if (isExpired(input.validUntil, input.today)) return { send: null, handle: [] };
  const left = daysBetween(input.today, input.validUntil);
  const reached = [...new Set(input.leads)]
    .filter((lead) => lead >= 0 && left <= lead && !input.handled.includes(lead))
    .sort((a, b) => b - a);
  if (reached.length === 0) return { send: null, handle: [] };
  return { send: reached[reached.length - 1]!, handle: reached };
}
