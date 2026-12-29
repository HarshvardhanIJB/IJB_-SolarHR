import { initTRPC, TRPCError } from '@trpc/server';
import {
  AccessDeniedError,
  ConflictError,
  DomainError,
  getEnv,
  hasPermission,
  loadActor,
  NotFoundError,
  ValidationError,
  withScope,
  type Actor,
  type RequestMeta,
  type ScopedSession,
} from '@solarhr/core';
import { eq, sql } from '@solarhr/db/orm';
import { orgs, type Database } from '@solarhr/db';
import { signalWorker } from './worker-signal';

/** The signed-in user as far as the transport knows (from the Better Auth session). */
export interface SessionUser {
  userId: string;
  orgId: string;
  userType: 'staff' | 'candidate';
  twoFactorEnabled: boolean;
}

export interface Context {
  /** Resolves with the database round-trip time, or rejects when the database is unreachable. */
  pingDb: () => Promise<{ latencyMs: number }>;
  getDb: () => Database;
  /** The session user, or null when signed out. */
  getSessionUser: () => Promise<SessionUser | null>;
  request: RequestMeta;
}

const production = () => getEnv().NODE_ENV === 'production';

/**
 * What a procedure says about who may call it, where a test can read it
 * (`routers/role-less.int.test.ts`). `permissions`: the caller must hold one of these, checked
 * before the input is read. A procedure without it is open to anyone signed in and must be listed,
 * with what its service does, in `routers/open-procedures.ts`.
 */
export interface ProcedureMeta {
  permissions?: readonly string[];
  /**
   * A read that is sent as a mutation only so that it goes by POST (global search: typed words stay
   * out of the request address). It wakes no worker: nobody has queued anything. The claim is held:
   * the transaction of `ctx.scope` is read only, so a write inside it fails.
   */
  writesNothing?: boolean;
}

const t = initTRPC
  .context<Context>()
  .meta<ProcedureMeta>()
  .create({
    errorFormatter({ shape: plain, error }) {
      // A refused purge names the documents it keeps (ids only); a refusal for want of attendance
      // records names the days (dates only); a refused run lock names who the month already paid; a
      // refused automation rule quotes its own words back (sample values only).
      const cause = error.cause as
        | {
            documentIds?: readonly string[];
            unknownDays?: readonly string[];
            paidNames?: readonly string[];
            phrase?: string;
          }
        | undefined;
      const kept = cause?.documentIds;
      const days = cause?.unknownDays;
      const paidNames = cause?.paidNames;
      const phrase = cause?.phrase;
      const shape =
        kept || days || paidNames || phrase
          ? {
              ...plain,
              data: {
                ...plain.data,
                ...(kept ? { documentIds: kept } : {}),
                ...(days ? { unknownDays: days } : {}),
                ...(paidNames ? { paidNames } : {}),
                ...(phrase ? { phrase } : {}),
              },
            }
          : plain;
      // Never send database or library error text to clients in production.
      if (error.code === 'INTERNAL_SERVER_ERROR' && production()) {
        return { ...shape, message: 'errors.internal', data: { ...shape.data, stack: undefined } };
      }
      return shape;
    },
  });

function toTrpcError(error: DomainError): TRPCError {
  const code =
    error instanceof AccessDeniedError
      ? 'FORBIDDEN'
      : error instanceof NotFoundError
        ? 'NOT_FOUND'
        : error instanceof ValidationError
          ? 'BAD_REQUEST'
          : error instanceof ConflictError
            ? 'CONFLICT'
            : 'BAD_REQUEST';
  return new TRPCError({ code, message: error.code, cause: error });
}

/** Maps core DomainErrors (thrown in services) to tRPC codes with a translation-key message. */
const domainErrors = t.middleware(async ({ next }) => {
  const result = await next();
  if (!result.ok && result.error.cause instanceof DomainError) {
    throw toTrpcError(result.error.cause);
  }
  return result;
});

export const router = t.router;
export const createCallerFactory = t.createCallerFactory;
/** A change made without signing in (a careers application) may queue work: tell a quiet worker. */
const signalOnPublicChange = t.middleware(({ type, meta, next }) => {
  if (type === 'mutation' && !meta?.writesNothing) signalWorker('queued');
  return next();
});

export const publicProcedure = t.procedure.use(domainErrors).use(signalOnPublicChange);

/**
 * True when a staff member's organisation requires a second factor and this session has none yet:
 * every signed-in route (tRPC and the few plain API routes) refuses them until they enrol.
 */
export async function mfaEnrolmentMissing(
  db: Database,
  actor: Actor,
  session: Pick<SessionUser, 'twoFactorEnabled'>,
): Promise<boolean> {
  if (actor.userType !== 'staff' || session.twoFactorEnabled) return false;
  const [org] = await db
    .select({ requireStaffMfa: orgs.requireStaffMfa })
    .from(orgs)
    .where(eq(orgs.id, actor.orgId));
  return org?.requireStaffMfa !== false;
}

/** Holds a `writesNothing` procedure to its word: the database refuses any write after this. */
const readOnly =
  <R>(work: (session: ScopedSession) => Promise<R>) =>
  async (session: ScopedSession): Promise<R> => {
    await session.tx.execute(sql`set transaction read only`);
    return work(session);
  };

/**
 * Signed-in users only. Loads the actor (roles, scopes) and enforces TOTP enrolment for staff when
 * the org requires it. Adds `ctx.actor`, `ctx.db` and `ctx.scope(work)` (a withScope shortcut).
 */
export const authedProcedure = publicProcedure.use(async ({ ctx, next, type, meta }) => {
  const session = await ctx.getSessionUser();
  if (!session) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'errors.auth.signedOut' });
  // Quiet-when-idle deployments: tell the worker someone is here (a change may have queued work).
  if (!meta?.writesNothing) signalWorker(type === 'mutation' ? 'queued' : 'activity');
  const db = ctx.getDb();
  // Unknown, disabled or other-org users are treated as signed out.
  const actor: Actor = await loadActor(db, {
    orgId: session.orgId,
    userId: session.userId,
    request: ctx.request,
  });
  if (!actor.active) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'errors.auth.signedOut' });
  }
  if (await mfaEnrolmentMissing(db, actor, session)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.auth.mfaEnrolmentRequired' });
  }
  return next({
    ctx: {
      actor,
      db,
      scope: <R>(work: (session: ScopedSession) => Promise<R>) =>
        withScope(db, actor, meta?.writesNothing ? readOnly(work) : work),
    },
  });
});

/**
 * Requires one of `permissions` at any scope; row-level scope is still applied by the scope helper.
 * The permissions are recorded on the procedure (`ProcedureMeta`), so a wrapper built on this is
 * known to be guarded.
 */
export function anyPermissionProcedure(...permissions: string[]) {
  return authedProcedure.meta({ permissions }).use(({ ctx, next }) => {
    if (!permissions.some((permission) => hasPermission(ctx.actor, permission))) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    }
    return next();
  });
}

/** Requires `permission` at any scope; row-level scope is still applied by the scope helper. */
export function permissionProcedure(permission: string) {
  return anyPermissionProcedure(permission);
}
