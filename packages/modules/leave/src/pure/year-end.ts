import type { TypeRules } from './type-rules';

/*
 * What happens to a balance when the leave year ends: it lapses, or carries forward up to a cap with
 * the excess lapsing or paid out. Leave taken after the year end but before the year is closed is
 * taken from the old balance first.
 */

export interface YearEndAmounts {
  /** What was left at the end of the year and has not been used since. */
  closingMilli: number;
  carryMilli: number;
  lapseMilli: number;
  encashMilli: number;
}

export function yearEndAmounts(input: {
  rule: NonNullable<TypeRules['yearEnd']>;
  /** The policy's balance cap for the grade, in thousandths (0 = none). */
  policyCapMilli: number;
  /** The balance on the last day of the year. */
  balanceAtEndMilli: number;
  /** Leave taken (less leave given back) since the year ended. */
  usedSinceMilli: number;
}): YearEndAmounts {
  const closing = Math.max(0, input.balanceAtEndMilli - Math.max(0, input.usedSinceMilli));
  if (input.rule.mode === 'lapse') {
    return { closingMilli: closing, carryMilli: 0, lapseMilli: closing, encashMilli: 0 };
  }
  const cap =
    input.rule.capDays === null ? input.policyCapMilli : Math.round(input.rule.capDays * 1000);
  // A cap of zero days set on the type means no limit, as in the policy.
  const carry = cap > 0 ? Math.min(closing, cap) : closing;
  const excess = closing - carry;
  return {
    closingMilli: closing,
    carryMilli: carry,
    lapseMilli: input.rule.excess === 'lapse' ? excess : 0,
    encashMilli: input.rule.excess === 'encash' ? excess : 0,
  };
}

/** Days that may be paid out on request, in thousandths. */
export function encashableMilli(input: {
  availableMilli: number;
  pendingMilli: number;
  keepMilli: number;
  maxPerYearMilli: number;
  /** Already paid out, or waiting, in this leave year. */
  usedThisYearMilli: number;
}): number {
  const spare = input.availableMilli - input.pendingMilli - input.keepMilli;
  const room = input.maxPerYearMilli - input.usedThisYearMilli;
  return Math.max(0, Math.min(spare, room));
}
