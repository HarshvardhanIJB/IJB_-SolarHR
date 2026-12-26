/*
 * Exit letters (OFF-05): relieving and experience letters, and the letter that ends the service of a
 * person who stopped coming. When each may be issued.
 */

export type LetterKind = 'relieving' | 'experience' | 'termination';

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
  // It tells the person their service has ended: it does not wait for them to clear anything.
  if (input.kind === 'termination') return null;
  if (input.today <= input.lastDay) return 'beforeLastDay';
  if (!input.employmentEnded) return 'employmentNotEnded';
  if (!input.clearanceComplete && !input.overridden) return 'clearancePending';
  return null;
}

/**
 * The letters a case offers: no relieving letter after a death; after abandonment the letter ending
 * the service instead of one relieving the person.
 */
export const lettersOffered = (reason: string): LetterKind[] =>
  reason === 'death'
    ? ['experience']
    : reason === 'abandonment'
      ? ['termination', 'experience']
      : ['relieving', 'experience'];
