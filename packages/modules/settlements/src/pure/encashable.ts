/**
 * Whether a settlement turns a leave balance into money: the types the company's settlement policy
 * lists, except comp off for a person classed exempt from overtime, who is never paid for extra work,
 * whatever the policy lists.
 */
export function encashableLeave(input: {
  listed: boolean;
  category: string;
  overtimeClass: 'eligible' | 'exempt' | null;
}): boolean {
  if (input.category === 'comp_off' && input.overtimeClass === 'exempt') return false;
  return input.listed;
}
