/*
 * Which status changes an interview allows. Pure; the browser uses it to show the right buttons.
 */

export const interviewStatuses = ['scheduled', 'completed', 'cancelled', 'no_show'] as const;
export type InterviewStatus = (typeof interviewStatuses)[number];

export type InterviewAction = 'reschedule' | 'cancel' | 'complete' | 'no_show';

const next: Record<InterviewAction, { from: readonly InterviewStatus[]; to: InterviewStatus }> = {
  reschedule: { from: ['scheduled', 'no_show'], to: 'scheduled' },
  cancel: { from: ['scheduled'], to: 'cancelled' },
  complete: { from: ['scheduled'], to: 'completed' },
  no_show: { from: ['scheduled'], to: 'no_show' },
};

export function nextStatus(from: InterviewStatus, action: InterviewAction): InterviewStatus | null {
  const rule = next[action];
  return rule.from.includes(from) ? rule.to : null;
}

export const allowedActions = (status: InterviewStatus): InterviewAction[] =>
  (Object.keys(next) as InterviewAction[]).filter((a) => next[a].from.includes(status));
