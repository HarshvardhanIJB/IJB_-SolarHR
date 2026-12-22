import { describe, expect, it } from 'vitest';
import { EMPTY_FILTER, matchesFilter } from './population';

describe('population filter', () => {
  const seat = { departmentId: 'd1', gradeId: 'g1', legalEntityId: 'e1' };
  it('an empty filter takes everyone', () => {
    expect(matchesFilter(EMPTY_FILTER, seat)).toBe(true);
    expect(
      matchesFilter(EMPTY_FILTER, { departmentId: null, gradeId: null, legalEntityId: null }),
    ).toBe(true);
  });
  it('every kind given must match', () => {
    expect(matchesFilter({ ...EMPTY_FILTER, departmentIds: ['d1'] }, seat)).toBe(true);
    expect(matchesFilter({ ...EMPTY_FILTER, departmentIds: ['d2'] }, seat)).toBe(false);
    expect(
      matchesFilter({ departmentIds: ['d1'], gradeIds: ['g2'], legalEntityIds: [] }, seat),
    ).toBe(false);
    expect(matchesFilter({ ...EMPTY_FILTER, gradeIds: ['g1'] }, { ...seat, gradeId: null })).toBe(
      false,
    );
  });
});
