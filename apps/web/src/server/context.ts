import { randomUUID } from 'node:crypto';
import type { Auth } from '@solarhr/core';
import type { Database } from '@solarhr/db';
import { getAuth } from './auth';
import { getDb } from './db';
import type { Context, SessionUser } from './trpc';

export interface ContextDeps {
  getDb: () => { db: Database; ping: () => Promise<{ latencyMs: number }> };
  getAuth: () => Promise<Auth>;
}

const defaultDeps: ContextDeps = { getDb, getAuth };

/** First address of x-forwarded-for, as set by the reverse proxy. */
function clientIp(headers: Headers): string | undefined {
  return headers.get('x-forwarded-for')?.split(',')[0]?.trim() || undefined;
}

/** Builds the tRPC context for one request. Dependencies are injectable for tests. */
export function createContextFactory(deps: ContextDeps = defaultDeps) {
  return function createContext({ req }: { req: Request }): Context {
    let session: Promise<SessionUser | null> | undefined;
    return {
      pingDb: () => deps.getDb().ping(),
      getDb: () => deps.getDb().db,
      getSessionUser: () => {
        session ??= deps.getAuth().then(async (auth) => {
          const result = await auth.api.getSession({ headers: req.headers });
          if (!result) return null;
          const user = result.user as typeof result.user & {
            orgId?: string;
            userType?: string;
            twoFactorEnabled?: boolean | null;
          };
          if (!user.orgId) return null;
          return {
            userId: user.id,
            orgId: user.orgId,
            userType: user.userType === 'staff' ? 'staff' : 'candidate',
            twoFactorEnabled: Boolean(user.twoFactorEnabled),
          };
        });
        return session;
      },
      request: {
        requestId: req.headers.get('x-request-id') ?? randomUUID(),
        ipAddress: clientIp(req.headers),
        userAgent: req.headers.get('user-agent') ?? undefined,
      },
    };
  };
}

export const createContext = createContextFactory();
