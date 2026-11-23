import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { proxy } from '../proxy';
import {
  hasSiteAccess,
  isGateExempt,
  SITE_COOKIE,
  siteCookieValue,
  sitePasswordMatches,
  siteGate,
} from './site-gate';

const SECRET = 'a-secret-that-is-long-enough-for-tests';
const PASSWORD = 'correct horse battery';
const request = (path: string, cookie?: string) =>
  new NextRequest(`http://localhost:3000${path}`, cookie ? { headers: { cookie } } : {});

describe('site password gate', () => {
  it('accepts only the cookie made from the current password', () => {
    const good = siteCookieValue(PASSWORD, SECRET);
    expect(hasSiteAccess(good, PASSWORD, SECRET)).toBe(true);
    expect(hasSiteAccess(good, 'another password', SECRET)).toBe(false);
    expect(hasSiteAccess(good, PASSWORD, 'another secret')).toBe(false);
    expect(hasSiteAccess(undefined, PASSWORD, SECRET)).toBe(false);
    expect(hasSiteAccess('x', PASSWORD, SECRET)).toBe(false);
  });

  it('compares the typed password without leaking length', () => {
    expect(sitePasswordMatches(PASSWORD, PASSWORD)).toBe(true);
    expect(sitePasswordMatches('wrong', PASSWORD)).toBe(false);
    expect(sitePasswordMatches('', PASSWORD)).toBe(false);
  });

  it('exempts only the password screen, its action, Next internals and the health check', () => {
    for (const path of [
      '/site-password',
      '/api/site-password',
      '/api/health',
      '/_next/static/x.js',
    ]) {
      expect(isGateExempt(path)).toBe(true);
    }
    for (const path of ['/', '/staff', '/api/trpc/health', '/api/auth/get-session', '/careers']) {
      expect(isGateExempt(path)).toBe(false);
    }
  });

  it('sends pages to the password screen and refuses API routes with 401', () => {
    const page = siteGate(request('/staff/leave?tab=1'), PASSWORD, SECRET);
    expect(page?.status).toBe(307);
    const location = new URL(page!.headers.get('location')!);
    expect(location.pathname).toBe('/site-password');
    expect(location.searchParams.get('next')).toBe('/staff/leave?tab=1');
    expect(siteGate(request('/api/trpc/me.get'), PASSWORD, SECRET)?.status).toBe(401);
    expect(siteGate(request('/api/auth/sign-in/email'), PASSWORD, SECRET)?.status).toBe(401);
  });

  it('lets a visitor with the cookie through', () => {
    const cookie = `${SITE_COOKIE}=${siteCookieValue(PASSWORD, SECRET)}`;
    expect(siteGate(request('/staff', cookie), PASSWORD, SECRET)).toBeNull();
    expect(siteGate(request('/api/trpc/me.get', cookie), PASSWORD, SECRET)).toBeNull();
  });
});

describe('proxy with and without a site password', () => {
  const saved = {
    password: process.env['SITE_PASSWORD'],
    secret: process.env['BETTER_AUTH_SECRET'],
  };
  afterEach(() => {
    if (saved.password === undefined) delete process.env['SITE_PASSWORD'];
    else process.env['SITE_PASSWORD'] = saved.password;
    if (saved.secret === undefined) delete process.env['BETTER_AUTH_SECRET'];
    else process.env['BETTER_AUTH_SECRET'] = saved.secret;
  });

  it('with the variable set, stops every page and API route before anything else', () => {
    process.env['SITE_PASSWORD'] = PASSWORD;
    process.env['BETTER_AUTH_SECRET'] = SECRET;
    expect(proxy(request('/')).headers.get('location')).toContain('/site-password');
    expect(proxy(request('/candidate/sign-in')).headers.get('location')).toContain(
      '/site-password',
    );
    expect(proxy(request('/api/trpc/me.get')).status).toBe(401);
    expect(proxy(request('/favicon.ico')).headers.get('location')).toContain('/site-password');
    // The screen itself and the health check stay reachable.
    expect(proxy(request('/site-password')).headers.get('location')).toBeNull();
    expect(proxy(request('/api/health')).status).toBe(200);
  });

  it('with the cookie, behaves as it always did (sign-in redirect for protected pages)', () => {
    process.env['SITE_PASSWORD'] = PASSWORD;
    process.env['BETTER_AUTH_SECRET'] = SECRET;
    const cookie = `${SITE_COOKIE}=${siteCookieValue(PASSWORD, SECRET)}`;
    const response = proxy(request('/staff', cookie));
    expect(new URL(response.headers.get('location')!).pathname).toBe('/staff/sign-in');
    expect(proxy(request('/api/trpc/me.get', cookie)).status).toBe(200);
  });

  it('with the variable unset, nothing is gated and API routes pass through', () => {
    delete process.env['SITE_PASSWORD'];
    expect(proxy(request('/')).headers.get('location')).toBeNull();
    expect(proxy(request('/api/trpc/health')).headers.get('location')).toBeNull();
  });
});
