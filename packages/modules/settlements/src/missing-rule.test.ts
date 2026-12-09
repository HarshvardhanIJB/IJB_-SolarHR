import { describe, expect, it } from 'vitest';
import { RulesError } from '@solarhr/rules';
import { PolicyMissingError } from './policy';
import { isContention, isMissingRule } from './settlements';

/*
 * The deadline lookup when a settlement opens catches only a missing rule or policy (the deadline is
 * then shown as not set); every other failure, a database error above all, is thrown (review).
 */
describe('the deadline catch', () => {
  it('treats only a missing rule or policy as "no deadline"', () => {
    expect(isMissingRule(new PolicyMissingError())).toBe(true);
    expect(isMissingRule(new RulesError('UNKNOWN_PACK', 'No wage_payment pack.'))).toBe(true);
  });

  it('never swallows a database or programming error', () => {
    const pg = Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
      severity: 'FATAL',
    });
    expect(isMissingRule(pg)).toBe(false);
    expect(isMissingRule(new TypeError('x is undefined'))).toBe(false);
    expect(isMissingRule('a string')).toBe(false);
    expect(isMissingRule(null)).toBe(false);
  });
});

describe('contention inside a compute (review 6)', () => {
  it('passes on deadlock, lock not available and serialization failure, also when wrapped', () => {
    for (const code of ['40P01', '55P03', '40001']) {
      expect(isContention(Object.assign(new Error('db'), { code }))).toBe(true);
      // The query builder wraps the driver's error: "Failed query: …" with the error as its cause.
      expect(
        isContention(
          new Error('Failed query', { cause: Object.assign(new Error('db'), { code }) }),
        ),
      ).toBe(true);
    }
  });

  it('keeps real failures failures', () => {
    expect(isContention(Object.assign(new Error('check'), { code: '23514' }))).toBe(false);
    expect(isContention(new Error('Failed query', { cause: new Error('no code') }))).toBe(false);
    expect(isContention(new PolicyMissingError())).toBe(false);
    expect(isContention(null)).toBe(false);
  });
});
