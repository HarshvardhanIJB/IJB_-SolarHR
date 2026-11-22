import { ageOn } from './nominations';

/*
 * Who may be covered by the health insurance (ONB-06), from the rules held as data: a relation, an
 * optional age limit and an optional head count per relation. Pure; no policy and no premium.
 */

export interface CoverRule {
  relation: string;
  label: string;
  maxAgeYears: number | null;
  maxCount: number | null;
}

export interface CoverMember {
  id: string;
  relation: string;
  fullName: string;
  dateOfBirth: string | null;
}

export type CoverProblem = 'relation' | 'age' | 'count' | 'unknown_age';

const norm = (relation: string) => relation.trim().toLowerCase().replace(/\s+/g, ' ');

export const ruleFor = (rules: readonly CoverRule[], relation: string) =>
  rules.find((r) => norm(r.relation) === norm(relation));

/** Whether one member could be covered on `date`, and why not. The head count is checked on the selection. */
export function memberEligibility(
  member: CoverMember,
  rules: readonly CoverRule[],
  date: string,
): { eligible: boolean; reason: CoverProblem | null } {
  const rule = ruleFor(rules, member.relation);
  if (!rule) return { eligible: false, reason: 'relation' };
  if (rule.maxAgeYears !== null) {
    if (!member.dateOfBirth) return { eligible: false, reason: 'unknown_age' };
    if (ageOn(member.dateOfBirth, date) > rule.maxAgeYears)
      return { eligible: false, reason: 'age' };
  }
  return { eligible: true, reason: null };
}

/** What is wrong with a selection of members to cover (empty when it is fine). */
export function coverProblems(
  selected: readonly CoverMember[],
  rules: readonly CoverRule[],
  date: string,
): { memberId: string; problem: CoverProblem }[] {
  const out: { memberId: string; problem: CoverProblem }[] = [];
  const perRelation = new Map<string, number>();
  for (const member of selected) {
    const verdict = memberEligibility(member, rules, date);
    if (!verdict.eligible) {
      out.push({ memberId: member.id, problem: verdict.reason! });
      continue;
    }
    const rule = ruleFor(rules, member.relation)!;
    const count = (perRelation.get(norm(rule.relation)) ?? 0) + 1;
    perRelation.set(norm(rule.relation), count);
    if (rule.maxCount !== null && count > rule.maxCount)
      out.push({ memberId: member.id, problem: 'count' });
  }
  return out;
}
