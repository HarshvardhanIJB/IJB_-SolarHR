import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';
import { isPublicPath, PATH_HEADER, signInUrl } from './lib/route-access';

/*
 * Request interception (Next.js 16 `proxy`, formerly `middleware`). Optimistic gate only: a
 * visitor with no session cookie who asks for a protected route goes to the right sign-in screen,
 * with `?next=` so they return afterwards. The server layouts under app/(staff), app/(candidate)
 * and app/(auth) make the real decision by validating the session. Which paths are public lives
 * in `lib/route-access.ts`.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (!isPublicPath(pathname) && !getSessionCookie(request, { cookiePrefix: 'solarhr' })) {
    return NextResponse.redirect(new URL(signInUrl(pathname, search), request.url));
  }

  // Layouts cannot see the URL, so hand them the requested path (set here, never trusted from the client).
  const headers = new Headers(request.headers);
  headers.set(PATH_HEADER, `${pathname}${search}`);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Everything except API routes, Next internals and files with an extension (images, fonts…).
  matcher: ['/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)'],
};
