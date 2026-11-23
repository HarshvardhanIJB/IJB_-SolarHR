import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';
import { isPublicPath, PATH_HEADER, signInUrl } from './lib/route-access';
import { siteGate } from './lib/site-gate';

/*
 * Request interception (Next.js 16 `proxy`, formerly `middleware`). Optimistic gate only: a
 * visitor with no session cookie who asks for a protected route goes to the right sign-in screen,
 * with `?next=` so they return afterwards. The server layouts under app/(staff), app/(candidate)
 * and app/(auth) make the real decision by validating the session. Which paths are public lives
 * in `lib/route-access.ts`.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // Site password (off unless SITE_PASSWORD is set): before any page or API route. Read straight
  // from the process environment because this file stays light; core's env schema validates it.
  const sitePassword = process.env['SITE_PASSWORD'];
  if (sitePassword) {
    const blocked = siteGate(
      request,
      sitePassword,
      process.env['BETTER_AUTH_SECRET'] ?? 'solarhr-site-gate',
    );
    if (blocked) return blocked;
  }

  // API routes and files carry their own checks (the matcher also lets them reach the gate above).
  if (pathname.startsWith('/api/') || /\.[a-zA-Z0-9]+$/.test(pathname)) {
    return NextResponse.next();
  }

  if (!isPublicPath(pathname) && !getSessionCookie(request, { cookiePrefix: 'solarhr' })) {
    return NextResponse.redirect(new URL(signInUrl(pathname, search), request.url));
  }

  // Layouts cannot see the URL, so hand them the requested path (set here, never trusted from the client).
  const headers = new Headers(request.headers);
  headers.set(PATH_HEADER, `${pathname}${search}`);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Everything except Next internals. API routes and files with an extension (images, fonts…) pass
  // through the site-password gate only; the session check below applies to pages.
  matcher: ['/((?!_next/).*)'],
};
