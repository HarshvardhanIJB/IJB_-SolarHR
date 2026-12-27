/** A leave balance on the last working day, as the settlement reads it from leave. */
export interface LeaveBalanceAtExit {
  code: string;
  name: string;
  category: string;
  balanceMilli: number;
}

/**
 * The settlement's leave lines: a balance is turned into money when the company's settlement policy
 * lists its type, except comp off for a person classed exempt from overtime, who is never paid for
 * extra work whatever the policy lists. When that exception takes days away the settlement says so.
 */
export function settlementLeave(input: {
  balances: readonly LeaveBalanceAtExit[];
  /** Leave type codes the policy lists, in upper case. */
  listed: ReadonlySet<string>;
  overtimeClass: 'eligible' | 'exempt' | null;
}): {
  lines: (LeaveBalanceAtExit & { encashable: boolean })[];
  warnings: 'COMP_OFF_EXEMPT_NOT_PAID'[];
} {
  let withheld = false;
  const lines = input.balances.map((balance) => {
    const listed = input.listed.has(balance.code.toUpperCase());
    const never = balance.category === 'comp_off' && input.overtimeClass === 'exempt';
    if (listed && never && balance.balanceMilli > 0) withheld = true;
    return { ...balance, encashable: listed && !never };
  });
  return { lines, warnings: withheld ? ['COMP_OFF_EXEMPT_NOT_PAID'] : [] };
}
