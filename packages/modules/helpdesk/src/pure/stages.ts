import { addDays, addMonths, daysBetween } from './dates';

/*
 * The stages of a confidential matter and their time limits. The limits are never written here:
 * they arrive as `StageLimits`, read from the organisation's rule packs (`posh_time_limits`,
 * `helpdesk_policy`). A late stage is shown as late; nothing here ever blocks a move.
 */

export type MatterKind = 'grievance' | 'posh';

export const POSH_STAGES = [
  'received',
  'acknowledged',
  'conciliation',
  'inquiry',
  'report',
  'action',
  'appeal',
  'closed',
] as const;

export const GRIEVANCE_STAGES = [
  'filed',
  'acknowledged',
  'under_review',
  'hearing',
  'decided',
  'appeal',
  'closed',
  'withdrawn',
] as const;

export type MatterStage = (typeof POSH_STAGES)[number] | (typeof GRIEVANCE_STAGES)[number];

export const FIRST_STAGE: Record<MatterKind, MatterStage> = {
  posh: 'received',
  grievance: 'filed',
};

const POSH_NEXT: Record<string, readonly MatterStage[]> = {
  received: ['acknowledged'],
  acknowledged: ['conciliation', 'inquiry'],
  conciliation: ['inquiry', 'closed'],
  inquiry: ['report'],
  report: ['action'],
  action: ['closed'],
  appeal: ['closed'],
  // The committee moves a closed matter to appeal once an appeal has been recorded (by either party).
  closed: ['appeal'],
};

const GRIEVANCE_NEXT: Record<string, readonly MatterStage[]> = {
  filed: ['acknowledged'],
  acknowledged: ['under_review'],
  under_review: ['hearing', 'decided'],
  hearing: ['decided'],
  decided: ['closed'],
  appeal: ['closed'],
  closed: ['appeal'],
  withdrawn: [],
};

/** The stages a matter may move to from `stage` by the committee's own action (appeal and withdrawal are the parties'). */
export function nextStages(kind: MatterKind, stage: string): readonly MatterStage[] {
  return (kind === 'posh' ? POSH_NEXT : GRIEVANCE_NEXT)[stage] ?? [];
}

export function isFinal(kind: MatterKind, stage: string): boolean {
  if (stage === 'withdrawn') return true;
  return stage === 'closed';
}

export interface StageLimits {
  posh: {
    complaintMonths: number;
    extensionMonths: number;
    inquiryDays: number;
    reportDays: number;
    actionDays: number;
    appealDays: number;
  };
  grievance: {
    ackDays: number;
    startDays: number;
    reviewDays: number;
    hearingDays: number;
    closeDays: number;
    appealDays: number;
  };
}

/** Days the stage may last, or null when the stage has no limit. */
export function stageLimitDays(
  kind: MatterKind,
  stage: string,
  limits: StageLimits,
): number | null {
  if (kind === 'posh') {
    const l = limits.posh;
    if (stage === 'inquiry') return l.inquiryDays;
    if (stage === 'report') return l.reportDays;
    if (stage === 'action') return l.actionDays;
    return null;
  }
  const g = limits.grievance;
  if (stage === 'filed') return g.ackDays;
  if (stage === 'acknowledged') return g.startDays;
  if (stage === 'under_review') return g.reviewDays;
  if (stage === 'hearing') return g.hearingDays;
  if (stage === 'decided') return g.closeDays;
  return null;
}

export interface StageClock {
  stage: string;
  startedOn: string;
  limitDays: number | null;
  dueOn: string | null;
  /** Positive when late (days past the due date), zero or negative otherwise; null without a limit. */
  daysLate: number | null;
  late: boolean;
}

export function stageClock(
  kind: MatterKind,
  stage: string,
  startedOn: string,
  today: string,
  limits: StageLimits,
): StageClock {
  const limitDays = stageLimitDays(kind, stage, limits);
  if (limitDays === null || isFinal(kind, stage)) {
    return { stage, startedOn, limitDays: null, dueOn: null, daysLate: null, late: false };
  }
  const dueOn = addDays(startedOn, limitDays);
  const daysLate = daysBetween(dueOn, today);
  return { stage, startedOn, limitDays, dueOn, daysLate, late: daysLate > 0 };
}

export type FilingWindow = 'within' | 'extended' | 'outside';

/**
 * Where a complaint of harassment sits against the filing window: within the first period, within
 * the extension (a reason is recorded), or beyond it (a reason is asked for too). Never a refusal.
 */
export function filingWindow(
  incidentOn: string,
  raisedOn: string,
  limits: Pick<StageLimits['posh'], 'complaintMonths' | 'extensionMonths'>,
): FilingWindow {
  if (raisedOn <= addMonths(incidentOn, limits.complaintMonths)) return 'within';
  if (raisedOn <= addMonths(incidentOn, limits.complaintMonths + limits.extensionMonths))
    return 'extended';
  return 'outside';
}

/** An appeal is open from the day a matter closes for this many days, and only once. */
export function appealOpen(input: {
  closedOn: string | null;
  today: string;
  appealDays: number;
  appealUsed: boolean;
}): boolean {
  if (input.appealUsed || !input.closedOn) return false;
  return input.today <= addDays(input.closedOn, input.appealDays);
}

export interface YearlySummary {
  received: number;
  closed: number;
  openBeyondInquiryLimit: number;
}

/** Counts only, for the committee's yearly report: nothing that names or describes a matter. */
export function yearlySummary(
  matters: readonly { raisedOn: string; stage: string; kind: MatterKind }[],
  input: { from: string; to: string; today: string; inquiryDays: number },
): YearlySummary {
  let received = 0;
  let closed = 0;
  let openBeyond = 0;
  for (const m of matters) {
    const inYear = m.raisedOn >= input.from && m.raisedOn <= input.to;
    if (inYear) received += 1;
    if (inYear && m.stage === 'closed') closed += 1;
    if (m.stage !== 'closed' && daysBetween(m.raisedOn, input.today) > input.inquiryDays)
      openBeyond += 1;
  }
  return { received, closed, openBeyondInquiryLimit: openBeyond };
}
