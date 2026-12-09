import { ConflictError } from '@solarhr/core';
import { describe, expect, it } from 'vitest';
import { isTransientError } from './transient';

const pg = (code: string) => Object.assign(new Error('Failed query'), { cause: { code } });

describe('whether a failed apply is tried again', () => {
  it('is, for a deadlock, a timeout, a restart or a lost connection', () => {
    for (const code of ['40P01', '40001', '57014', '57P01', '57P03', '08006', '53300'])
      expect(isTransientError(pg(code)), code).toBe(true);
    expect(isTransientError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isTransientError(new Error('Connection terminated unexpectedly'))).toBe(true);
  });

  it('is not, for a rule, a constraint or anything unknown', () => {
    expect(isTransientError(new ConflictError('errors.movements.seatHeld'))).toBe(false);
    for (const code of ['23505', '23514', '23P01', 'P0001', '42501'])
      expect(isTransientError(pg(code)), code).toBe(false);
    expect(isTransientError(new TypeError('x is not a function'))).toBe(false);
  });
});
