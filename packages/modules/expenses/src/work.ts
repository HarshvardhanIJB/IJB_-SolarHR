import { hasPermission, type ScopedSession } from '@solarhr/core';
import { payableClaims } from './pay';
import { expensePermissions as p } from './permissions';
import { verifyQueue } from './verify';

export interface ExpenseWork {
  /** Claims waiting for the person to check (their own never counted), with the oldest submission date. */
  verify: { count: number; oldest: string | null } | null;
  /** Approved claims waiting for the person to choose how to pay or to record the payment. */
  pay: { count: number; oldest: string | null } | null;
}

/**
 * What the home asks: how many claims wait for this person at the desk and at payment, from the
 * module's own reads under the person's own permissions and scope. A claim set to be paid with
 * salary waits for the payroll run, not for a payer, so it is not counted.
 */
export async function expenseWork(s: ScopedSession): Promise<ExpenseWork> {
  const out: ExpenseWork = { verify: null, pay: null };
  if (hasPermission(s.actor, p['expenses.claim.verify'])) {
    const queue = await verifyQueue(s);
    const dates = queue
      .map((c) => c.submittedOn)
      .filter((d): d is string => d !== null)
      .sort();
    out.verify = { count: queue.length, oldest: dates[0] ?? null };
  }
  if (hasPermission(s.actor, p['expenses.claim.pay']) && s.actor.userId) {
    const me = s.actor.userId;
    const claims = (await payableClaims(s)).filter((c) => c.route !== 'salary');
    const mine = claims.filter((c) => c.nextStep === 'payer' && c.id !== me);
    const dates = mine
      .map((c) => c.submittedOn)
      .filter((d): d is string => d !== null)
      .sort();
    out.pay = { count: mine.length, oldest: dates[0] ?? null };
  }
  return out;
}
