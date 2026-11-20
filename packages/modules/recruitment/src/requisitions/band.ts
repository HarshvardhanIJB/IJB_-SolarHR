import type { ScopedSession } from '@solarhr/core';

/*
 * THE SALARY-BAND CHECK HOOK. Budget is a declared range for now. When salary bands per grade
 * exist (a later package, from `@solarhr/rules`), that package calls `registerSalaryBandCheck`
 * once at start-up and every requisition's range is checked when it is saved and submitted. No
 * band values live here.
 */

export interface SalaryBandCheckInput {
  gradeId: string;
  gradeCode: string;
  gradeRank: number;
  minPaise: bigint;
  maxPaise: bigint;
  /** The target joining date: the band in force on that day applies. */
  asOf: string;
  departmentId: string;
  legalEntityId: string | null;
}

export type SalaryBandCheckResult = { ok: true } | { ok: false; code: string };
export type SalaryBandCheck = (
  s: ScopedSession,
  input: SalaryBandCheckInput,
) => Promise<SalaryBandCheckResult>;

const allowAll: SalaryBandCheck = async () => ({ ok: true });
let current: SalaryBandCheck = allowAll;

export function registerSalaryBandCheck(check: SalaryBandCheck): void {
  current = check;
}

export function resetSalaryBandCheck(): void {
  current = allowAll;
}

export const checkSalaryBand: SalaryBandCheck = (s, input) => current(s, input);
