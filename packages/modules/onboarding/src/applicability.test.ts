import { describe, expect, it } from 'vitest';
import {
  applicability,
  esiAppliesFromLines,
  joinsMidYear,
  parseConditions,
  postingKindOf,
  type Condition,
} from './applicability';
import { SECTIONS, sectionApplies, stepStatus, firstOpenStep } from './steps';

const cond = (c: Condition) => c;

describe('applicability', () => {
  it('applies to everybody without conditions', () => {
    expect(applicability([], {})).toBe('applies');
  });

  it('checks each operator', () => {
    const facts = { gradeRank: 5, stateCode: 'MH', firstJob: true, postingKind: 'site' } as const;
    expect(applicability([cond({ fact: 'gradeRank', op: 'gte', value: 5 })], facts)).toBe(
      'applies',
    );
    expect(applicability([cond({ fact: 'gradeRank', op: 'lte', value: 4 })], facts)).toBe('not');
    expect(applicability([cond({ fact: 'stateCode', op: 'in', value: ['MH', 'GJ'] })], facts)).toBe(
      'applies',
    );
    expect(applicability([cond({ fact: 'stateCode', op: 'not_in', value: ['MH'] })], facts)).toBe(
      'not',
    );
    expect(applicability([cond({ fact: 'firstJob', op: 'eq', value: false })], facts)).toBe('not');
    expect(applicability([cond({ fact: 'postingKind', op: 'neq', value: 'office' })], facts)).toBe(
      'applies',
    );
  });

  it('needs every condition to hold', () => {
    const facts = { gradeRank: 5, stateCode: 'GJ' } as const;
    expect(
      applicability(
        [
          cond({ fact: 'gradeRank', op: 'gte', value: 5 }),
          cond({ fact: 'stateCode', op: 'eq', value: 'MH' }),
        ],
        facts,
      ),
    ).toBe('not');
  });

  it('is unknown until the candidate has answered, and a refusal still wins', () => {
    const first = cond({ fact: 'firstJob', op: 'eq', value: false });
    expect(applicability([first], {})).toBe('unknown');
    expect(applicability([first], { firstJob: null })).toBe('unknown');
    expect(
      applicability([first, cond({ fact: 'gradeRank', op: 'lte', value: 1 })], { gradeRank: 9 }),
    ).toBe('not');
  });

  it('drops malformed conditions instead of trusting them', () => {
    expect(parseConditions([{ fact: 'salary', op: 'eq', value: 1 }])).toEqual([]);
    expect(parseConditions([{ fact: 'stateCode', op: 'eq', value: 'MH' }])).toHaveLength(1);
    expect(parseConditions(null)).toEqual([]);
  });

  it('derives the posting kind from the location kind', () => {
    expect(postingKindOf('project_site')).toBe('site');
    expect(postingKindOf('head_office')).toBe('office');
    expect(postingKindOf('branch')).toBe('office');
    expect(postingKindOf(null)).toBeNull();
  });

  it('knows a joining date part-way through a financial year (the first month is a setting)', () => {
    expect(joinsMidYear('2026-04-01', 4)).toBe(false);
    expect(joinsMidYear('2026-04-02', 4)).toBe(true);
    expect(joinsMidYear('2026-12-01', 4)).toBe(true);
    expect(joinsMidYear('2027-01-01', 1)).toBe(false);
  });

  it('reads ESI from what the esi pack produced, not from a ceiling', () => {
    expect(esiAppliesFromLines([{ code: 'esi.employee', amount: '15000' }])).toBe(true);
    expect(esiAppliesFromLines([{ code: 'esi.employer', amount: '0' }])).toBe(false);
    expect(esiAppliesFromLines([{ code: 'pf.employee', amount: '180000' }])).toBe(false);
    expect(esiAppliesFromLines([])).toBe(false);
  });
});

describe('sections and steps', () => {
  const def = (key: string) => SECTIONS.find((s) => s.key === key)!;

  it('adds the ESI declaration only when ESI applies', () => {
    expect(sectionApplies(def('esi_declaration'), { esiApplies: false, firstJob: false })).toBe(
      'not',
    );
    expect(sectionApplies(def('esi_declaration'), { esiApplies: true, firstJob: false })).toBe(
      'applies',
    );
  });

  it('asks for earlier employment only from someone who has had a job', () => {
    expect(sectionApplies(def('experience'), { esiApplies: false, firstJob: null })).toBe(
      'unknown',
    );
    expect(sectionApplies(def('experience'), { esiApplies: false, firstJob: true })).toBe('not');
    expect(sectionApplies(def('experience'), { esiApplies: false, firstJob: false })).toBe(
      'applies',
    );
  });

  it('shows a step by its items and lands the candidate on what needs them', () => {
    expect(stepStatus([])).toBe('done');
    expect(stepStatus([{ status: 'not_started', mandatory: true }])).toBe('not_started');
    expect(
      stepStatus([
        { status: 'accepted', mandatory: true },
        { status: 'rejected', mandatory: true },
      ]),
    ).toBe('needs_attention');
    expect(
      stepStatus([
        { status: 'submitted', mandatory: true },
        { status: 'accepted', mandatory: true },
      ]),
    ).toBe('submitted');
    expect(
      stepStatus([
        { status: 'in_progress', mandatory: true },
        { status: 'accepted', mandatory: true },
      ]),
    ).toBe('in_progress');
    expect(
      firstOpenStep([
        { key: 'about', status: 'done' },
        { key: 'contact', status: 'in_progress' },
        { key: 'family', status: 'needs_attention' },
      ]),
    ).toBe('family');
    expect(firstOpenStep([{ key: 'about', status: 'done' }])).toBe('review');
  });
});
