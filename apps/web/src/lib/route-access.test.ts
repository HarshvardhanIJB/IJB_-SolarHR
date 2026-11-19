import { describe, expect, it } from 'vitest';
import { areaOf, isPublicPath, safeNextPath, signInUrl } from './route-access';

describe('isPublicPath', () => {
  it.each(['/', '/staff/sign-in', '/staff/sign-in/', '/staff/two-factor', '/staff/reset-password'])(
    '%s is public',
    (path) => expect(isPublicPath(path)).toBe(true),
  );
  it.each([
    '/candidate/sign-in',
    '/showcase',
    '/showcase/portal',
    '/api/auth/get-session',
    '/api/trpc/health',
  ])('%s is public', (path) => expect(isPublicPath(path)).toBe(true));
  it.each([
    '/staff',
    '/staff/account/security',
    '/staff/setup-two-factor',
    '/candidate',
    '/hiring',
    '/showcases',
  ])('%s is protected', (path) => expect(isPublicPath(path)).toBe(false));
});

describe('areaOf and signInUrl', () => {
  it('sends candidate paths to the candidate sign-in and the rest to staff', () => {
    expect(areaOf('/candidate')).toBe('candidate');
    expect(areaOf('/candidate/offer')).toBe('candidate');
    expect(areaOf('/candidates')).toBe('staff');
    expect(areaOf('/staff/account/security')).toBe('staff');
  });
  it('remembers where the visitor was going', () => {
    expect(signInUrl('/staff/account/security', '?tab=2')).toBe(
      '/staff/sign-in?next=%2Fstaff%2Faccount%2Fsecurity%3Ftab%3D2',
    );
    expect(signInUrl('/candidate/offer')).toBe('/candidate/sign-in?next=%2Fcandidate%2Foffer');
  });
});

describe('safeNextPath', () => {
  const fallback = '/staff';
  it('keeps same-site paths', () => {
    expect(safeNextPath('/staff/account/security?x=1', fallback)).toBe(
      '/staff/account/security?x=1',
    );
  });
  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    '/staff\r\nSet-Cookie: x=1',
    'javascript:alert(1)',
    '/staff/sign-in',
    '/api/auth/sign-out',
    '',
  ])('rejects %j', (value) => expect(safeNextPath(value, fallback)).toBe(fallback));
  it('uses the fallback for missing values', () => {
    expect(safeNextPath(null, fallback)).toBe(fallback);
    expect(safeNextPath(undefined, fallback)).toBe(fallback);
  });
});
