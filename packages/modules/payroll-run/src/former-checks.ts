import { ConflictError, type ScopedSession } from '@solarhr/core';

/*
 * WP-39: checks another module puts in front of a payment after exit. Each says which of the given
 * people's dues are never paid through payroll after they left (decided: the dues of someone who has
 * died go to a nominee or heirs outside payroll, never to the person's own account under their PAN).
 * Payroll imports no such module: each registers itself (settlements does, from its settlements of
 * reason `death`). With none registered nothing is paid after exit: an import that was lost must not
 * let such a payment through. Payroll words the refusal without the reason (whoever prepares a run
 * may not see how someone left).
 */

export interface FormerPerson {
  personId: string;
  employmentId: string;
}

/** The people (ids) of `people` whose dues are not paid through payroll after they left. */
export type FormerPaymentCheck = (
  s: ScopedSession,
  people: readonly FormerPerson[],
) => Promise<ReadonlySet<string>>;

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
 * The people of `people` not paid through payroll after they left, by every registered check.
 * Refuses (`formerCheckMissing`) when no check is registered.
 */
export async function notThroughPayroll(
  s: ScopedSession,
  people: readonly FormerPerson[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (people.length === 0) return out;
  if (checks.size === 0) {
    if (noneExpected) return out;
    throw new ConflictError('errors.payrollRun.formerCheckMissing');
  }
  for (const check of checks.values()) for (const id of await check(s, people)) out.add(id);
  return out;
}
