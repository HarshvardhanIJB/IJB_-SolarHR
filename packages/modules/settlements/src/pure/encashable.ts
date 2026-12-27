/** A leave balance on the last working day, as the settlement reads it from leave. */
export interface LeaveBalanceAtExit {
  code: string;
  name: string;
  category: string;
  balanceMilli: number;
  /** Of a comp off balance: the days earned while the person was classed exempt from overtime. */
  exemptMilli: number;
}

/**
 * The settlement's leave lines: a balance is turned into money when the company's settlement policy
 * lists its type, except comp off earned while its holder was exempt from overtime, which is never
 * money whatever the policy lists. Each day is judged by the class on the day it was earned, so comp
 * off earned before someone became exempt is still paid. When the exception takes days away the
 * settlement says so.
 */
export function settlementLeave(input: {
  balances: readonly LeaveBalanceAtExit[];
  /** Leave type codes the policy lists, in upper case. */
  listed: ReadonlySet<string>;
}): {
  lines: (LeaveBalanceAtExit & {
    encashable: boolean;
    /** The most that may be paid for, where days are withheld; null when none are. */
    payableMilli: number | null;
  })[];
  warnings: 'COMP_OFF_EXEMPT_NOT_PAID'[];
} {
  let withheld = false;
  const lines = input.balances.map((balance) => {
    const listed = input.listed.has(balance.code.toUpperCase());
    const held = balance.category === 'comp_off' ? balance.exemptMilli : 0;
    const taken = listed ? Math.min(held, Math.max(0, balance.balanceMilli)) : 0;
    if (taken === 0) return { ...balance, encashable: listed, payableMilli: null };
    withheld = true;
    const payable = balance.balanceMilli - taken;
    return { ...balance, encashable: payable > 0, payableMilli: payable };
  });
  return { lines, warnings: withheld ? ['COMP_OFF_EXEMPT_NOT_PAID'] : [] };
}

/**
 * Of a comp off balance, the days earned while exempt from overtime: each unused credit goes by the
 * day it was earned (a balance brought in or adjusted by hand: the day it took effect). Should the
 * balance hold days no credit accounts for, they go by the class on the last working day.
 */
export function exemptCompOff(input: {
  balanceMilli: number;
  credits: readonly { earnedOn: string; remainingMilli: number }[];
  /** The days, among those the credits were earned on, the person was classed exempt. */
  exemptOn: ReadonlySet<string>;
  exemptAtExit: boolean;
}): number {
  let exempt = 0;
  let traced = 0;
  for (const credit of input.credits) {
    traced += credit.remainingMilli;
    if (input.exemptOn.has(credit.earnedOn)) exempt += credit.remainingMilli;
  }
  if (input.exemptAtExit) exempt += Math.max(0, input.balanceMilli - traced);
  return exempt;
}
