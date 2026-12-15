/* Relieving and experience letters (OFF-05): when each may be issued. */

export type LetterKind = 'relieving' | 'experience';

export function letterBlock(input: {
  kind: LetterKind;
  reason: string;
  stage: string;
  today: string;
  lastDay: string | null;
  employmentEnded: boolean;
  clearanceComplete: boolean;
  overridden: boolean;
}):
  | 'noRelievingOnDeath'
  | 'notApproved'
  | 'beforeLastDay'
  | 'employmentNotEnded'
  | 'clearancePending'
  | null {
  if (input.kind === 'relieving' && input.reason === 'death') return 'noRelievingOnDeath';
  if (!['approved', 'left'].includes(input.stage) || !input.lastDay) return 'notApproved';
  if (input.today <= input.lastDay) return 'beforeLastDay';
  if (!input.employmentEnded) return 'employmentNotEnded';
  if (!input.clearanceComplete && !input.overridden) return 'clearancePending';
  return null;
}

/** The letters a case offers (no relieving letter after a death). */
export const lettersOffered = (reason: string): LetterKind[] =>
  reason === 'death' ? ['experience'] : ['relieving', 'experience'];
