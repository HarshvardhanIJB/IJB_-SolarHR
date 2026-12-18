import { describe, expect, it } from 'vitest';
import { loadErrorKind, loadErrorView } from './load-error-kind';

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

describe('loadErrorView', () => {
  it('a signed-out error offers the way to sign in, whatever the screen’s words', () => {
    expect(loadErrorView('signedOut', false)).toEqual({ words: 'code', action: 'signIn' });
    expect(loadErrorView('signedOut', true)).toEqual({ words: 'code', action: 'signIn' });
  });
  it('no access without a title says only that: never the screen’s text for a failure under it', () => {
    expect(loadErrorView('noAccess', false)).toEqual({ words: 'code', action: 'none' });
  });
  it('a failure, or a screen with its own title, keeps the screen’s words and the retry', () => {
    expect(loadErrorView('failed', false)).toEqual({ words: 'screen', action: 'retry' });
    expect(loadErrorView('failed', true)).toEqual({ words: 'screen', action: 'retry' });
    expect(loadErrorView('noAccess', true)).toEqual({ words: 'screen', action: 'retry' });
  });
});
