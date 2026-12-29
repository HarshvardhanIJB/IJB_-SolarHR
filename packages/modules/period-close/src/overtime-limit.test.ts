import { RulesError, type RuleBook } from '@solarhr/rules';
import { describe, expect, it } from 'vitest';
import { readOvertimeLimit } from './policy';

const failing = (error: Error) =>
  ({
    resolve: () => {
      throw error;
    },
  }) as unknown as RuleBook;

describe('the state’s overtime limit', () => {
  it('is none only where no rule is in force', () => {
    expect(readOvertimeLimit(failing(new RulesError('NO_RULE', 'None.')), '2026-10-01', 'MH')).toBe(
      null,
    );
  });

  it('is never taken as none when reading it failed', () => {
    expect(() => readOvertimeLimit(failing(new Error('boom')), '2026-10-01', 'MH')).toThrow('boom');
  });
});
