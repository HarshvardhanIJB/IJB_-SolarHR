import { describe, expect, it } from 'vitest';
import { RulesError } from '@solarhr/rules';
import { PolicyMissingError } from './policy';
import { isMissingRule } from './settlements';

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
