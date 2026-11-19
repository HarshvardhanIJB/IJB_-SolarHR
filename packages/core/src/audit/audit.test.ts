import { describe, expect, it } from 'vitest';
import { changedFields, REDACTED, redactRecord } from './audit';

describe('audit values', () => {
  it('redacts declared and conventional sensitive keys', () => {
    const out = redactRecord(
      { name: 'A', panEnc: 'v1.x', panBidx: 'abc', panLast4: '234F', salary: 1000n, password: 'p' },
      ['salary'],
    );
    expect(out).toEqual({
      name: 'A',
      panEnc: REDACTED,
      panBidx: REDACTED,
      panLast4: '234F',
      salary: REDACTED,
      password: REDACTED,
    });
  });

  it('serialises dates and bigints and lists changed fields', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    expect(redactRecord({ at, n: 5n })).toEqual({ at: '2026-01-01T00:00:00.000Z', n: '5' });
    expect(
      changedFields(
        { name: 'A', code: 'X', updatedAt: at },
        { name: 'B', code: 'X', updatedAt: new Date() },
      ),
    ).toEqual(['name']);
  });
});
