/*
 * The pure rules of an onboarding case (WP-17): which status an item or a case can move to, who is
 * waiting on whom, and when a "to follow" document is due and reminded. No database, no clock: the
 * date is always passed in (the organisation's own date), so every function here is a plain test.
 */

export const CASE_STATES = ['open', 'in_review', 'verified', 'cancelled'] as const;
export type CaseState = (typeof CASE_STATES)[number];

export const ITEM_STATES = [
  'not_started',
  'in_progress',
  'submitted',
  'accepted',
  'rejected',
  'to_follow',
] as const;
export type ItemState = (typeof ITEM_STATES)[number];

export type ItemAction =
  /** The candidate (or HR on their behalf) saves some of the item. */
  | 'save'
  /** The candidate submits the item for checking. */
  | 'submit'
  | 'accept'
  | 'reject'
  /** HR sends a finished item back to the candidate with a reason (re-trigger). */
  | 'reopen'
  /** A mandatory document is promised for later. */
  | 'to_follow';

/** Items that HR does not decide (consents are recorded) are accepted when submitted. */
export interface ItemTraits {
  needsReview: boolean;
  /** A document that may be promised for later. */
  toFollowAllowed?: boolean;
}

/**
 * The status after an action, or null when the action does not apply in that status. A saved item
 * is "in progress" until submitted; a submitted item waits for a decision; a rejected item goes back
 * to the candidate, who saves a change and submits again. An accepted item can only be sent back by
 * HR (`reopen`), never edited in place.
 */
export function nextItemState(
  from: ItemState,
  action: ItemAction,
  traits: ItemTraits = { needsReview: true },
): ItemState | null {
  switch (action) {
    case 'save':
      return from === 'accepted' ? null : 'in_progress';
    case 'submit':
      if (from !== 'in_progress' && from !== 'to_follow') return null;
      return traits.needsReview ? 'submitted' : 'accepted';
    case 'accept':
      return from === 'submitted' ? 'accepted' : null;
    case 'reject':
      return from === 'submitted' ? 'rejected' : null;
    case 'reopen':
      return from === 'not_started' || from === 'rejected' ? null : 'rejected';
    case 'to_follow':
      if (!traits.toFollowAllowed) return null;
      return from === 'not_started' || from === 'in_progress' || from === 'rejected'
        ? 'to_follow'
        : null;
  }
}

export interface ItemLike {
  status: ItemState;
  mandatory: boolean;
}

/** An optional item nobody has started is not part of the case's progress. */
const counts = (item: ItemLike) => item.mandatory || item.status !== 'not_started';

/** Everything the candidate had to do is done: nothing is still missing, in progress or sent back. */
export function candidateIsDone(items: readonly ItemLike[]): boolean {
  return items
    .filter(counts)
    .every((i) => i.status === 'submitted' || i.status === 'accepted' || i.status === 'to_follow');
}

/** The case status that the items say it should have (a cancelled case stays cancelled). */
export function caseStateFrom(current: CaseState, items: readonly ItemLike[]): CaseState {
  if (current === 'cancelled') return 'cancelled';
  const counted = items.filter(counts);
  if (counted.length === 0) return 'open';
  if (!candidateIsDone(items)) return 'open';
  return counted.every((i) => i.status === 'accepted' || i.status === 'to_follow')
    ? 'verified'
    : 'in_review';
}

export type WaitingOn = 'candidate' | 'hr' | 'nobody';

/** Who the case is waiting for. */
export function waitingOn(state: CaseState, items: readonly ItemLike[]): WaitingOn {
  if (state === 'verified' || state === 'cancelled') return 'nobody';
  return candidateIsDone(items) ? 'hr' : 'candidate';
}

/**
 * Whether `who` has something to do on the case right now. Unlike `waitingOn` (the one name shown in
 * the "Waiting on" column), both can be true at once: documents already sent for checking are work for
 * HR while the candidate still has other steps to finish. A verified or cancelled case needs nobody.
 */
export function hasWorkFor(
  who: 'candidate' | 'hr',
  state: CaseState,
  items: readonly ItemLike[],
): boolean {
  if (state === 'verified' || state === 'cancelled') return false;
  if (who === 'candidate') return !candidateIsDone(items);
  return items.some((i) => i.status === 'submitted') || waitingOn(state, items) === 'hr';
}

// ---------------------------------------------------------------------------------------- dates

const DAY = 86_400_000;
const parse = (date: string) => Date.parse(`${date}T00:00:00Z`);

export function addDays(date: string, days: number): string {
  return new Date(parse(date) + days * DAY).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((parse(to) - parse(from)) / DAY);
}

/** The date a "to follow" document is due: a number of days (a setting) after joining. */
export function toFollowDueDate(joiningDate: string, days: number): string {
  return addDays(joiningDate, days);
}

/** The date the candidate should have finished by: a number of days (a setting) before joining. */
export function caseDueDate(joiningDate: string, daysBefore: number): string {
  return addDays(joiningDate, -daysBefore);
}

/** Days left to joining (negative once the joining date has passed). */
export function daysToJoining(today: string, joiningDate: string): number {
  return daysBetween(today, joiningDate);
}

/**
 * The lead time of the reminder that is due for a due date on `today`: the tightest lead already
 * reached (so a missed run sends the closest one, not three at once), or null when none is reached
 * yet. Lead 0 and overdue both count as the tightest.
 */
export function reminderLeadReached(
  dueDate: string,
  today: string,
  leadDays: readonly number[],
): number | null {
  const left = daysBetween(today, dueDate);
  const reached = leadDays.filter((lead) => left <= lead);
  return reached.length === 0 ? null : Math.min(...reached);
}

export interface FollowItem {
  itemId: string;
  status: ItemState;
  toFollowDue: string | null;
}

/** To-follow documents with a reminder due today, with the lead that applies. Sent ones are filtered by the caller. */
export function remindersDue(
  items: readonly FollowItem[],
  today: string,
  leadDays: readonly number[],
): { itemId: string; leadDays: number; dueDate: string }[] {
  const out: { itemId: string; leadDays: number; dueDate: string }[] = [];
  for (const item of items) {
    if (item.status !== 'to_follow' || !item.toFollowDue) continue;
    const lead = reminderLeadReached(item.toFollowDue, today, leadDays);
    if (lead !== null) out.push({ itemId: item.itemId, leadDays: lead, dueDate: item.toFollowDue });
  }
  return out;
}

export function isOverdue(dueDate: string | null, today: string): boolean {
  return dueDate !== null && dueDate < today;
}

/** Statuses an item can be in when it counts as handed over for the purposes of the desk queue. */
export const AWAITING_HR: readonly ItemState[] = ['submitted'];
export const AWAITING_CANDIDATE: readonly ItemState[] = ['not_started', 'in_progress', 'rejected'];
