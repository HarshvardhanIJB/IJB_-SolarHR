import { SEPARATION_REASONS, type SeparationReason } from '@solarhr/payroll';

/*
 * Stages of an exit case (the database refuses the same moves, migration 0031):
 *
 *   proposed ──raise──▶ pending ──approve──▶ approved ──day after last day──▶ left
 *      │                  │  ▲                  │
 *   dismissed      sent back│ │resubmit        withdrawn (change approved before the last day)
 *                         ▼  │
 *                     sent_back ──withdraw──▶ withdrawn       pending ──reject──▶ rejected
 *
 *   approved / left ──employment open again──▶ reinstated   (the case no longer counts as an exit)
 */

/**
 * Kinds HR records (everything settlements knows but a resignation, and abandonment, which only an
 * absence case with its notices raises).
 */
export type HrReason = Exclude<SeparationReason, 'resignation' | 'abandonment'>;
export const HR_REASONS = SEPARATION_REASONS.filter(
  (r): r is HrReason => r !== 'resignation' && r !== 'abandonment',
);
/** Kinds that are nothing against the person; any other, a new one included, is sensitive. */
const ORDINARY: readonly SeparationReason[] = [
  'resignation',
  'retirement',
  'end_of_contract',
  'death',
  'disablement',
];
export const SENSITIVE_REASONS: readonly SeparationReason[] = SEPARATION_REASONS.filter(
  (r) => !ORDINARY.includes(r),
);

export const OPEN_STAGES = ['proposed', 'pending', 'sent_back', 'approved'] as const;

export const isOpen = (stage: string): boolean =>
  (OPEN_STAGES as readonly string[]).includes(stage);

/**
 * A resignation the person sent themself. One HR records for them (from an absence case) is an exit
 * HR raised like any other.
 */
export const isOwnResignation = (c: { reason: string; origin?: string }): boolean =>
  c.reason === 'resignation' && c.origin !== 'hr';

/**
 * Whether the person sees the case in self-service: their own resignation always; an exit HR
 * raised only once it is approved; a death never (there is nobody to show it to).
 */
export const shownToPerson = (c: { reason: string; stage: string; origin?: string }): boolean => {
  if (c.reason === 'death') return false;
  return isOwnResignation(c)
    ? c.stage !== 'proposed'
    : c.stage === 'approved' || c.stage === 'left';
};

/**
 * Why a withdrawal or a new last working day cannot be asked for now (null when it can): only an
 * approved exit, before its last working day, while the settlement is still a draft.
 */
export function changeBlock(input: {
  stage: string;
  today: string;
  lastDay: string | null;
  settlementStatus: string | null;
  pendingChange: boolean;
}): 'notApproved' | 'lastDayPassed' | 'settlementMoved' | 'changePending' | null {
  if (input.stage !== 'approved' || !input.lastDay) return 'notApproved';
  if (input.today > input.lastDay) return 'lastDayPassed';
  if (input.settlementStatus && !['draft', 'cancelled'].includes(input.settlementStatus))
    return 'settlementMoved';
  if (input.pendingChange) return 'changePending';
  return null;
}

/** What a reader who may see the person, but not read exit cases, sees of an exit. */
export type ExitVisibility = 'full' | 'date_only';

/**
 * The person sees the kind of an exit they raised themself; of one HR raised, their own pages say
 * only that the employment ends and when. Everyone else needs to read the case.
 */
export const visibilityOf = (input: {
  canReadCase: boolean;
  isSelf: boolean;
  raisedBySelf: boolean;
}): ExitVisibility =>
  (input.isSelf ? input.raisedBySelf : input.canReadCase) ? 'full' : 'date_only';

/**
 * Whether the employment an approved exit ended is open again: its end was taken back (the
 * settlement cancelled with the end put back, or HR reopened it) or moved past the last working
 * day. An earlier end is not a reinstatement.
 */
export function employmentReopened(input: {
  stage: string;
  lastDay: string | null;
  endDate: string | null;
}): boolean {
  if (!['approved', 'left', 'reinstated'].includes(input.stage) || !input.lastDay) return false;
  return input.endDate === null || input.endDate > input.lastDay;
}
