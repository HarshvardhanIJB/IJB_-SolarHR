/*
 * Which routes need a signed-in user. Protected is the default: a route is public only if it is
 * listed here. To make a new route public (for example a careers page), add its path to
 * `publicPaths` or its section to `publicPrefixes`. Pure functions, used by `src/proxy.ts` and by
 * the server layouts, so they are unit tested without a server.
 */

export const SIGN_IN = { staff: '/staff/sign-in', candidate: '/candidate/sign-in' } as const;
export const HOME = { staff: '/staff', candidate: '/candidate' } as const;
export type Area = keyof typeof SIGN_IN;

/** Request header on which the proxy forwards the requested path and query to server layouts. */
export const PATH_HEADER = 'x-solarhr-path';

/** The screens that sign people in or recover access. Reachable signed out. */
export const authScreens: readonly string[] = [
  SIGN_IN.staff,
  '/staff/two-factor',
  '/staff/reset-password',
  // A one-time invitation to set the first password (the token is after `#`).
  '/staff/invitation',
  SIGN_IN.candidate,
];

/** Exact public paths (besides the auth screens). */
/** `/setup` is the first-run screen of a real site; it answers "not found" once used. */
export const publicPaths: readonly string[] = ['/', '/site-password', '/setup', ...authScreens];

/** Public sections. `/showcase` is the design showcase; `/api` carries its own auth. */
export const publicPrefixes: readonly string[] = ['/showcase', '/api', '/_next', '/careers'];

function normalise(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0] ?? '/';
  return path.length > 1 ? path.replace(/\/+$/, '') : path || '/';
}

export function isAuthScreen(pathname: string): boolean {
  return authScreens.includes(normalise(pathname));
}

export function isPublicPath(pathname: string): boolean {
  const path = normalise(pathname);
  return (
    publicPaths.includes(path) ||
    publicPrefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
  );
}

/** Which sign-in a protected path belongs to: the candidate portal or the staff app. */
export function areaOf(pathname: string): Area {
  const path = normalise(pathname);
  return path === '/candidate' || path.startsWith('/candidate/') ? 'candidate' : 'staff';
}

/**
 * A same-site path to return to after signing in, or `fallback`. Rejects absolute and
 * protocol-relative URLs, backslashes, control characters, the API and the sign-in screens.
 */
export function safeNextPath(raw: string | null | undefined, fallback: string): string {
  if (!raw || raw.length > 2000) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return fallback;
  const path = normalise(raw);
  if (isAuthScreen(path) || path === '/api' || path.startsWith('/api/')) return fallback;
  return raw;
}

/** Sign-in URL for a protected path, remembering where the visitor was going. */
export function signInUrl(pathname: string, search = ''): string {
  const target = `${normalise(pathname)}${search}`;
  const base = SIGN_IN[areaOf(pathname)];
  return target === '/' ? base : `${base}?next=${encodeURIComponent(target)}`;
}
