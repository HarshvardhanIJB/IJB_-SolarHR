import { ConflictError, type ScopedSession } from '@solarhr/core';

/*
 * WP-39: checks another module puts in front of a payment after exit. Each says which of the given
 * people are not paid after exit, and why: `not_through_payroll` (decided: the dues of someone who
 * has died go to a nominee or heirs outside payroll, never to the person's own account under their
 * PAN) or `settlement_unpaid` (an approved final settlement not yet paid: it is paid by a run of the
 * month they left, where its levies are worked out, never as one-off items after exit).
 * Payroll imports no such module: each registers itself (settlements does, from its final
 * settlements). With none registered nothing is paid after exit: an import that was lost must not
 * let such a payment through. Payroll words a death without the reason (whoever prepares a run may
 * not see how someone left); an unpaid settlement names the run that pays it.
 */

export interface FormerPerson {
  personId: string;
  employmentId: string;
}

export type FormerPaymentReason = 'not_through_payroll' | 'settlement_unpaid';

/** The people of `people` who are not paid after exit, by person id, with the reason. */
export type FormerPaymentCheck = (
  s: ScopedSession,
  people: readonly FormerPerson[],
) => Promise<ReadonlyMap<string, FormerPaymentReason>>;

const checks = new Map<string, FormerPaymentCheck>();
let noneExpected = false;

/** Registers a check under `key` (registering again replaces it); returns how to take it away. */
export function registerFormerPaymentCheck(key: string, check: FormerPaymentCheck): () => void {
  checks.set(key, check);
  return () => {
    if (checks.get(key) === check) checks.delete(key);
  };
}

/** For tests of payroll alone, which run with no module in front of it: said explicitly. */
export function allowNoFormerPaymentChecks(allowed = true): void {
  if (process.env.NODE_ENV === 'production')
    throw new Error('allowNoFormerPaymentChecks is for tests only');
  noneExpected = allowed;
}

/**
 * The people of `people` not paid after exit, with the reason, by every registered check (a death
 * wins over an unpaid settlement). Refuses (`formerCheckMissing`) when no check is registered.
 */
export async function notThroughPayroll(
  s: ScopedSession,
  people: readonly FormerPerson[],
): Promise<Map<string, FormerPaymentReason>> {
  const out = new Map<string, FormerPaymentReason>();
  if (people.length === 0) return out;
  if (checks.size === 0) {
    if (noneExpected) return out;
    throw new ConflictError('errors.payrollRun.formerCheckMissing');
  }
  for (const check of checks.values())
    for (const [id, reason] of await check(s, people))
      if (out.get(id) !== 'not_through_payroll') out.set(id, reason);
  return out;
}
