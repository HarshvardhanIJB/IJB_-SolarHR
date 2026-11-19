import { afterEach, describe, expect, it } from 'vitest';
import {
  decodeFacts,
  encodeFacts,
  evaluateCondition,
  registerConditionValueSource,
  resetConditionValueSources,
  stepApplies,
} from './facts';
import { workflowInputSchema } from './workflows';

const context = { orgId: '00000000-0000-0000-0000-000000000000', at: new Date() };

describe('approval facts and conditions', () => {
  afterEach(() => resetConditionValueSources());

  it('round-trips bigint money through JSON', () => {
    const encoded = encodeFacts({ amountPaise: 12_345_678_901_234n, grade: 'G4', days: 3 });
    expect(JSON.parse(JSON.stringify(encoded))).toEqual({
      amountPaise: { $bigint: '12345678901234' },
      grade: 'G4',
      days: 3,
    });
    expect(decodeFacts(JSON.parse(JSON.stringify(encoded)))).toEqual({
      amountPaise: 12_345_678_901_234n,
      grade: 'G4',
      days: 3,
    });
  });

  it('compares bigint paise exactly, beyond float precision', () => {
    const big = 9_007_199_254_740_993n; // 2^53 + 1
    expect(evaluateCondition({ op: 'gt' }, big, '9007199254740992')).toBe(true);
    expect(evaluateCondition({ op: 'lte' }, big, '9007199254740992')).toBe(false);
    expect(evaluateCondition({ op: 'gte' }, 5_000_000n, '5000000')).toBe(true);
    expect(evaluateCondition({ op: 'lt' }, 4_999_999n, '5000000')).toBe(true);
  });

  it('handles lists, equality and undecidable comparisons', () => {
    expect(evaluateCondition({ op: 'in' }, 'G7', ['G7', 'G8'])).toBe(true);
    expect(evaluateCondition({ op: 'not_in' }, 'G2', ['G7', 'G8'])).toBe(true);
    expect(evaluateCondition({ op: 'eq' }, 'ENG', 'ENG')).toBe(true);
    expect(evaluateCondition({ op: 'neq' }, 'ENG', 'FIN')).toBe(true);
    expect(evaluateCondition({ op: 'gt' }, 'G7', 'G5')).toBe('unknown'); // grades are not ordered
    expect(evaluateCondition({ op: 'gt' }, 5n, 'abc')).toBe('unknown');
    expect(evaluateCondition({ op: 'eq' }, undefined, 'x')).toBe('unknown');
  });

  it('applies a step unless a condition is definitely false', async () => {
    const director = [{ fact: 'amountPaise', op: 'gte' as const, value: '5000000' }];
    expect(await stepApplies(director, { amountPaise: 6_000_000n }, context)).toBe(true);
    expect(await stepApplies(director, { amountPaise: 1n }, context)).toBe(false);
    expect(await stepApplies(director, {}, context)).toBe(true);
    expect(await stepApplies([], {}, context)).toBe(true);
  });

  it('reads limits from a registered value source (the rules hook)', async () => {
    const condition = [
      { fact: 'amountPaise', op: 'gte' as const, valueFrom: { source: 'rules', key: 'limit' } },
    ];
    // No source registered yet: undecidable, so the step applies.
    expect(await stepApplies(condition, { amountPaise: 1n }, context)).toBe(true);
    registerConditionValueSource('rules', async ({ key }) =>
      key === 'limit' ? '1000' : undefined,
    );
    expect(await stepApplies(condition, { amountPaise: 999n }, context)).toBe(false);
    expect(await stepApplies(condition, { amountPaise: 1000n }, context)).toBe(true);
  });

  it('validates workflow definitions', () => {
    const base = {
      entityType: 'leave.request',
      name: 'x',
      effectiveFrom: new Date(),
      fallbackRoleKey: 'hr_admin',
    };
    expect(workflowInputSchema.safeParse({ ...base, steps: [] }).success).toBe(false);
    expect(
      workflowInputSchema.safeParse({
        ...base,
        steps: [{ name: 'A', approver: { kind: 'user', ref: 'not-a-uuid' } }],
      }).success,
    ).toBe(false);
    expect(
      workflowInputSchema.safeParse({
        ...base,
        steps: [
          {
            name: 'A',
            approver: { kind: 'role', ref: 'director' },
            conditions: [{ fact: 'amountPaise', op: 'gte' }],
          },
        ],
      }).success,
    ).toBe(false);
  });
});
