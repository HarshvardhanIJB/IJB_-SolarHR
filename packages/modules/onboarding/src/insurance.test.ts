import { describe, expect, it } from 'vitest';
import { coverProblems, memberEligibility, type CoverMember, type CoverRule } from './insurance';

const rules: CoverRule[] = [
  { relation: 'spouse', label: 'Spouse', maxAgeYears: null, maxCount: 1 },
  { relation: 'child', label: 'Child', maxAgeYears: 25, maxCount: 2 },
  { relation: 'parent', label: 'Parent', maxAgeYears: null, maxCount: 2 },
];
const member = (id: string, relation: string, dateOfBirth: string | null = null): CoverMember => ({
  id,
  relation,
  fullName: `Member ${id}`,
  dateOfBirth,
});
const ON = '2026-12-01';

describe('who may be covered', () => {
  it('follows the relations of the rules, not a list in code', () => {
    expect(memberEligibility(member('a', 'Spouse'), rules, ON).eligible).toBe(true);
    expect(memberEligibility(member('a', 'cousin'), rules, ON)).toEqual({
      eligible: false,
      reason: 'relation',
    });
    expect(
      memberEligibility(
        member('a', 'cousin'),
        [...rules, { relation: 'cousin', label: 'Cousin', maxAgeYears: null, maxCount: null }],
        ON,
      ).eligible,
    ).toBe(true);
  });

  it('applies the age limit of the relation, and needs a date of birth for it', () => {
    expect(memberEligibility(member('c', 'child', '2005-12-02'), rules, ON).eligible).toBe(true);
    expect(memberEligibility(member('c', 'child', '2000-01-01'), rules, ON)).toEqual({
      eligible: false,
      reason: 'age',
    });
    expect(memberEligibility(member('c', 'child', null), rules, ON)).toEqual({
      eligible: false,
      reason: 'unknown_age',
    });
  });

  it('limits the number covered per relation', () => {
    const selected = [
      member('1', 'child', '2015-01-01'),
      member('2', 'child', '2016-01-01'),
      member('3', 'child', '2017-01-01'),
    ];
    expect(coverProblems(selected, rules, ON)).toEqual([{ memberId: '3', problem: 'count' }]);
    expect(coverProblems(selected.slice(0, 2), rules, ON)).toEqual([]);
  });

  it('reports every member that cannot be covered', () => {
    const problems = coverProblems(
      [member('x', 'neighbour'), member('s', 'spouse'), member('s2', 'spouse')],
      rules,
      ON,
    );
    expect(problems).toEqual([
      { memberId: 'x', problem: 'relation' },
      { memberId: 's2', problem: 'count' },
    ]);
  });
});
