import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { safeNextPath } from './route-access';

/*
 * Site password. When the SITE_PASSWORD variable is set, the whole site (every page and every API
 * route) asks for it once, so a hosted dev site is not public. It is not a substitute for sign-in:
 * it only keeps strangers out; people still sign in as usual. The visitor proves they know it with
 * a cookie holding an HMAC of the password, so changing the password signs everyone out of the gate.
 * Pure functions plus one proxy helper; read by src/proxy.ts before anything else.
 */

export const SITE_COOKIE = 'solarhr-site';
export const SITE_PASSWORD_PAGE = '/site-password';
export const SITE_PASSWORD_ACTION = '/api/site-password';
export const SITE_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/** Reachable without the cookie: the password page and its action, Next internals, the health check. */
export function isGateExempt(pathname: string): boolean {
  return (
    pathname === SITE_PASSWORD_PAGE ||
    pathname === SITE_PASSWORD_ACTION ||
    pathname === '/api/health' ||
    pathname === '/_next' ||
    pathname.startsWith('/_next/')
  );
}

/** The key the gate cookie is made with: the auth secret (always set in production). */
export function siteGateSecret(): string {
  return process.env['BETTER_AUTH_SECRET'] || 'solarhr-site-gate';
}

export function siteCookieValue(password: string, secret: string): string {
  return createHmac('sha256', secret).update(`site-password:${password}`).digest('hex');
}

export function hasSiteAccess(
  cookieValue: string | undefined,
  password: string,
  secret: string,
): boolean {
  if (!cookieValue) return false;
  const given = Buffer.from(cookieValue);
  const expected = Buffer.from(siteCookieValue(password, secret));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Constant-time comparison of the typed password with the configured one. */
export function sitePasswordMatches(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * The proxy's gate: null when the request may continue, otherwise the response that stops it
 * (a redirect to the password page for pages, 401 JSON for API routes).
 */
export function siteGate(
  request: NextRequest,
  password: string,
  secret: string,
): NextResponse | null {
  const { pathname, search } = request.nextUrl;
  if (isGateExempt(pathname)) return null;
  if (hasSiteAccess(request.cookies.get(SITE_COOKIE)?.value, password, secret)) return null;
  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'site_password_required' }, { status: 401 });
  }
  const target = safeNextPath(`${pathname}${search}`, '');
  const url = new URL(SITE_PASSWORD_PAGE, request.url);
  if (target && target !== '/') url.searchParams.set('next', target);
  return NextResponse.redirect(url);
}
