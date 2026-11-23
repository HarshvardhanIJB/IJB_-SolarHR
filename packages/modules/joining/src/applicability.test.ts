import { describe, expect, it } from 'vitest';
import { applicability, appliesTo, parseConditions } from './applicability';

const facts = { gradeRank: 6, gradeCode: 'L6', locationKind: 'project_site', postingKind: 'site' };

describe('applicability of tasks, policies and plans', () => {
  it('applies when there are no conditions', () => {
    expect(applicability([], facts)).toBe('applies');
    expect(appliesTo(undefined, facts)).toBe(true);
  });
  it('requires every condition to hold', () => {
    const site = { fact: 'postingKind', op: 'eq', value: 'site' } as const;
    const senior = { fact: 'gradeRank', op: 'lte', value: 3 } as const;
    expect(applicability([site], facts)).toBe('applies');
    expect(applicability([site, senior], facts)).toBe('not');
    expect(applicability([{ fact: 'gradeCode', op: 'in', value: ['L5', 'L6'] }], facts)).toBe(
      'applies',
    );
    expect(applicability([{ fact: 'gradeCode', op: 'not_in', value: ['L6'] }], facts)).toBe('not');
  });
  it('is unknown, and adds nothing, when a fact is not known', () => {
    expect(applicability([{ fact: 'stateCode', op: 'eq', value: 'GJ' }], facts)).toBe('unknown');
    expect(appliesTo([{ fact: 'stateCode', op: 'eq', value: 'GJ' }], facts)).toBe(false);
  });
  it('ignores a malformed list rather than applying it', () => {
    expect(parseConditions([{ fact: 'salary', op: 'eq', value: 1 }])).toEqual([]);
    expect(parseConditions('x')).toEqual([]);
  });
});
