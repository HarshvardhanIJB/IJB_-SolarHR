import { describe, expect, it } from 'vitest';
import { loadErrorKind } from './load-error-kind';

const trpc = (code: string) => ({ message: 'x', data: { code } });

describe('loadErrorKind', () => {
  it('says "no access" for FORBIDDEN and NOT_FOUND', () => {
    expect(loadErrorKind(trpc('FORBIDDEN'))).toBe('noAccess');
    expect(loadErrorKind(trpc('NOT_FOUND'))).toBe('noAccess');
  });
  it('says "signed out" for UNAUTHORIZED', () => {
    expect(loadErrorKind(trpc('UNAUTHORIZED'))).toBe('signedOut');
  });
  it('says "failed" for everything else, including a network error without a code', () => {
    expect(loadErrorKind(trpc('INTERNAL_SERVER_ERROR'))).toBe('failed');
    expect(loadErrorKind(trpc('TIMEOUT'))).toBe('failed');
    expect(loadErrorKind(new TypeError('Failed to fetch'))).toBe('failed');
    expect(loadErrorKind(null)).toBe('failed');
    expect(loadErrorKind(undefined)).toBe('failed');
  });
});
