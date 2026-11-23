import { getEnv } from '@solarhr/core';
import { safeNextPath } from '../../../lib/route-access';
import {
  SITE_COOKIE,
  SITE_COOKIE_MAX_AGE,
  SITE_PASSWORD_PAGE,
  siteCookieValue,
  siteGateSecret,
  sitePasswordMatches,
} from '../../../lib/site-gate';

export const dynamic = 'force-dynamic';

// Wrong guesses per address, in memory (this is a small hosted dev site, one process).
const attempts = new Map<string, { count: number; resetAt: number }>();
const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 10;

function allowed(ip: string, now = Date.now()): boolean {
  const entry = attempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    attempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_ATTEMPTS;
}

function redirect(location: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { location, ...headers } });
}

/** POST /api/site-password: checks the site password and sets the access cookie. */
export async function POST(request: Request): Promise<Response> {
  const env = getEnv();
  const expected = env.SITE_PASSWORD;
  if (!expected) return redirect('/');
  const form = await request.formData().catch(() => null);
  const password = form?.get('password');
  const next = safeNextPath(
    typeof form?.get('next') === 'string' ? String(form?.get('next')) : '',
    '/',
  );
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const retry = `${SITE_PASSWORD_PAGE}?error=1${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}`;
  if (!allowed(ip) || typeof password !== 'string' || !sitePasswordMatches(password, expected)) {
    return redirect(retry);
  }
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  const value = siteCookieValue(expected, siteGateSecret());
  return redirect(next, {
    'set-cookie': `${SITE_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SITE_COOKIE_MAX_AGE}${secure}`,
  });
}
