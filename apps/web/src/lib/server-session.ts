import { TRPCError } from '@trpc/server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getAuth } from '../server/auth';
import { createContext } from '../server/context';
import { signalWorker } from '../server/worker-signal';
import { appRouter } from '../server/routers/_app';
import { createCallerFactory } from '../server/trpc';
import { HOME, PATH_HEADER, SIGN_IN, signInUrl, type Area } from './route-access';

/** The signed-in user as the screens need them (server components and layouts only). */
export interface ServerSession {
  userId: string;
  orgId: string;
  name: string;
  userType: Area;
  twoFactorEnabled: boolean;
}

/** Validates the session cookie against the database. Null when signed out, disabled or stale. */
export const getServerSession = cache(async (): Promise<ServerSession | null> => {
  // Reading the request headers first makes every page behind a guard dynamic: nothing here may be
  // prerendered at build time (there is no session, and no database, then).
  const requestHeaders = await headers();
  const auth = await getAuth();
  const result = await auth.api.getSession({ headers: requestHeaders });
  if (!result) return null;
  const user = result.user as typeof result.user & {
    orgId?: string;
    userType?: string;
    twoFactorEnabled?: boolean | null;
    status?: string;
  };
  if (!user.orgId || user.status === 'disabled') return null;
  // A signed-in page view: tell the worker someone is here (a no-op unless the quiet switch is on).
  signalWorker('activity');
  return {
    userId: user.id,
    orgId: user.orgId,
    name: user.name,
    userType: user.userType === 'staff' ? 'staff' : 'candidate',
    twoFactorEnabled: Boolean(user.twoFactorEnabled),
  };
});

/** The path (and query) the proxy recorded for this request, or null. */
async function requestedPath(): Promise<string | null> {
  const value = (await headers()).get(PATH_HEADER);
  return value?.startsWith('/') ? value : null;
}

/**
 * Layout guard for a signed-in area: signed-out visitors go to that area's sign-in and come back
 * afterwards; people signed in to the other area go to their own home.
 */
export async function requireSession(area: Area): Promise<ServerSession> {
  const session = await getServerSession();
  if (!session) {
    const path = await requestedPath();
    if (!path) redirect(SIGN_IN[area]);
    const url = new URL(path, 'http://placeholder.invalid');
    redirect(signInUrl(url.pathname, url.search));
  }
  if (session.userType !== area) redirect(HOME[session.userType]);
  return session;
}

/** Layout guard for the sign-in screens: signed-in people go to their own home instead. */
export async function redirectIfSignedIn(): Promise<void> {
  const session = await getServerSession();
  if (session) redirect(HOME[session.userType]);
}

const createCaller = createCallerFactory(appRouter);

/** The candidate's own offer behind a signing request, for the link its notice carries. */
export async function loadOfferForSigningRequest(requestId: string): Promise<string | null> {
  const requestHeaders = await headers();
  const caller = createCaller(
    createContext({ req: new Request('http://localhost/api/trpc', { headers: requestHeaders }) }),
  );
  const found = await caller.offers.candidate.bySigningRequest({ requestId }).catch(() => null);
  return found?.offerId ?? null;
}

/**
 * Staff profile for the app shell, through the `me.get` procedure. That procedure refuses staff
 * who have not enrolled two-step verification when the organisation requires it; they are sent to
 * the set-up screen.
 */
export async function loadStaffProfile(): Promise<{
  role: string | null;
  nav: Awaited<ReturnType<ReturnType<typeof createCaller>['home']['nav']>> | null;
}> {
  const requestHeaders = await headers();
  const caller = createCaller(
    createContext({ req: new Request('http://localhost/api/trpc', { headers: requestHeaders }) }),
  );
  let role: string | null = null;
  let nav: Awaited<ReturnType<typeof caller.home.nav>> | null = null;
  let destination: string | null = null;
  try {
    const me = await caller.me.get();
    role = me.grants[0]?.role ?? null;
    nav = await caller.home.nav();
  } catch (error) {
    if (error instanceof TRPCError && error.code === 'FORBIDDEN') {
      if (error.message === 'errors.auth.mfaEnrolmentRequired')
        destination = '/staff/setup-two-factor';
      else throw error;
    } else if (error instanceof TRPCError && error.code === 'UNAUTHORIZED') {
      destination = SIGN_IN.staff;
    } else throw error;
  }
  if (destination) redirect(destination);
  return { role, nav };
}
