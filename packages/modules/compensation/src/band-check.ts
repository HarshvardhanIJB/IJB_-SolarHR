import type { ScopedSession } from '@solarhr/core';
import { policyBook, salaryBand } from './policy';

/*
 * The requisition budget check. The recruitment module calls a registered check whenever a
 * requisition's per-year budget is saved or submitted (`registerSalaryBandCheck`); the web server
 * registers this function at start-up. A declared budget range must sit inside the grade's band on the
 * target date. A grade with no band in force is not checked (there is nothing to check against).
 */

export interface BandCheckInput {
  gradeCode: string;
  minPaise: bigint;
  maxPaise: bigint;
  asOf: string;
}

export type BandCheckResult = { ok: true } | { ok: false; code: string };

export async function checkBudgetAgainstBand(
  s: ScopedSession,
  input: BandCheckInput,
): Promise<BandCheckResult> {
  const band = salaryBand(await policyBook(s), input.gradeCode, input.asOf);
  if (!band) return { ok: true };
  // A requisition may declare only an upper limit (the minimum is then stored as zero): an
  // undeclared minimum is not judged, the maximum always is.
  if (input.maxPaise < band.minPaise || (input.minPaise > 0n && input.minPaise < band.minPaise))
    return { ok: false, code: 'errors.compensation.budgetBelowBand' };
  if (input.maxPaise > band.maxPaise)
    return { ok: false, code: 'errors.compensation.budgetAboveBand' };
  return { ok: true };
}
