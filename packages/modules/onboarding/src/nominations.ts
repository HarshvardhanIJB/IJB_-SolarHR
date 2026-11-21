/*
 * Nominations (ONB-04): shares are basis points (100 % = 10 000) so thirds can be written without
 * floats, and must total exactly 100 %. A nominee below the age of majority (a setting) needs a
 * guardian. Pure.
 */

export const FULL_SHARE = 10_000;

export interface NomineeLike {
  fullName: string;
  relation: string;
  dateOfBirth?: string | null | undefined;
  shareBp: number;
  guardianName?: string | null | undefined;
}

export function shareTotal(nominees: readonly { shareBp: number }[]): number {
  return nominees.reduce((sum, n) => sum + n.shareBp, 0);
}

export type NominationProblem =
  | 'none'
  | 'total'
  | 'share'
  | 'name'
  | 'minor_without_guardian'
  | 'minor_needs_date';

/** Equal shares that total exactly 100 %: the remainder goes to the first nominees, one basis point each. */
export function splitEvenly(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(FULL_SHARE / count);
  const extra = FULL_SHARE - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Completed years on a date. */
export function ageOn(dateOfBirth: string, date: string): number {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}

export function isMinor(dateOfBirth: string, date: string, majorityYears: number): boolean {
  return ageOn(dateOfBirth, date) < majorityYears;
}

/** What is wrong with a list of nominees on `date`, or an empty list when it is fine. */
export function nominationProblems(
  nominees: readonly NomineeLike[],
  date: string,
  majorityYears: number,
  options: { required?: boolean } = {},
): NominationProblem[] {
  const problems = new Set<NominationProblem>();
  if (nominees.length === 0) return options.required === false ? [] : ['none'];
  if (shareTotal(nominees) !== FULL_SHARE) problems.add('total');
  for (const nominee of nominees) {
    if (!nominee.fullName.trim() || !nominee.relation.trim()) problems.add('name');
    if (nominee.shareBp < 1 || nominee.shareBp > FULL_SHARE) problems.add('share');
    if (nominee.dateOfBirth) {
      if (isMinor(nominee.dateOfBirth, date, majorityYears) && !nominee.guardianName?.trim())
        problems.add('minor_without_guardian');
    }
  }
  return [...problems];
}

/** `3334` → `33.34 %` (for documents; screens use the number field). */
export function shareText(bp: number): string {
  const whole = Math.floor(bp / 100);
  const frac = String(bp % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}
