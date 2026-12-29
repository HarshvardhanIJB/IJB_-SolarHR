import { betterAuth, type BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { phoneNumber, twoFactor } from 'better-auth/plugins';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { and, eq } from '@solarhr/db/orm';
import {
  accounts,
  orgs,
  roleAssignments,
  roles,
  sessions,
  twoFactors,
  users,
  calendarFeeds,
  verifications,
  type Database,
} from '@solarhr/db';
import { businessDate } from '../access/actor';
import { writeAudit } from '../audit/audit';
import { endCalendarFeed, type FeedEndedBy } from '../notifications/calendar-feed';
import type { FieldCipher } from '../crypto/field-cipher';
import { createHashedOtpVerifier, createOtpHasher, hashOtpValue } from './otp-hash';
import type { OtpSender } from './otp-sender';
import { consumeRateLimit, type RateLimitRule } from './rate-limit';

/*
 * Authentication (CORE-04) on Better Auth:
 * - Candidates: phone OTP (`/phone-number/send-otp`, `/phone-number/verify`; sign-up on first verify).
 * - Staff: email or phone + password (`/sign-in/email`, `/sign-in/phone-number`) with TOTP 2FA
 *   (`/two-factor/*`). Staff accounts are provisioned (`provisionStaffUser`), never self-registered.
 *   Staff cannot sign in by OTP.
 * Extension points, not built: SSO (`extraPlugins`, e.g. Better Auth's SSO plugin) and IP / geo
 * restrictions (`signInPolicy`, consulted before every session is created).
 */

export interface AuthPolicy {
  otpLength: number;
  otpExpiresInSeconds: number;
  otpAllowedAttempts: number;
  /** OTP sends per phone number, across all IPs. */
  otpSendsPerPhone: RateLimitRule;
  /** OTP sends per IP. */
  otpSendsPerIp: RateLimitRule;
  /** Sign-in and code-verification attempts per IP. */
  signInPerIp: RateLimitRule;
  minPasswordLength: number;
  totpLockout: { maxFailedAttempts: number; durationSeconds: number };
}

export const defaultAuthPolicy: AuthPolicy = {
  otpLength: 6,
  otpExpiresInSeconds: 300,
  otpAllowedAttempts: 3,
  otpSendsPerPhone: { window: 3600, max: 5 },
  otpSendsPerIp: { window: 60, max: 3 },
  signInPerIp: { window: 60, max: 10 },
  minPasswordLength: 12,
  totpLockout: { maxFailedAttempts: 5, durationSeconds: 900 },
};

export interface SignInAttempt {
  userId: string;
  userType: 'staff' | 'candidate';
  /** Better Auth endpoint path, e.g. `/sign-in/email`. */
  path: string | undefined;
  ipAddress: string | null;
  userAgent: string | null;
}

/** Extension point for IP allow-lists, geo restrictions, device checks. Default: allow. */
export interface SignInPolicy {
  check(attempt: SignInAttempt): Promise<{ allow: true } | { allow: false; reason: string }>;
}

export const allowAllSignInPolicy: SignInPolicy = { check: async () => ({ allow: true }) };

export interface CreateAuthOptions {
  db: Database;
  /** Org this deployment signs users into (candidates are created in it). */
  orgId: string;
  baseURL: string;
  secret: string;
  production: boolean;
  otpSender: OtpSender;
  /** Used to key per-phone rate limits without storing phone numbers. */
  cipher: FieldCipher;
  policy?: Partial<AuthPolicy>;
  signInPolicy?: SignInPolicy;
  /** Extra Better Auth plugins, e.g. SSO. */
  extraPlugins?: BetterAuthPlugin[];
  trustedOrigins?: string[];
  /** Header carrying the client IP, set by your proxy. Default x-forwarded-for. */
  ipAddressHeaders?: string[];
}

export const PHONE_E164 = /^\+[1-9]\d{7,14}$/;

const RESET_REQUEST_PATH = '/phone-number/request-password-reset';
const OTP_SEND_PATHS = new Set(['/phone-number/send-otp', RESET_REQUEST_PATH]);
const VERIFY_PATH = '/phone-number/verify';
const TWO_FACTOR_VERIFY_PATHS = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/verify-otp',
]);

/** Self-service acts that sign a person's other devices out. */
const ENDS_OTHER_SESSIONS = new Set([
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/change-password',
]);

export function createAuth(options: CreateAuthOptions) {
  // Who asked to sign other devices out, per request, until the act has succeeded or failed.
  const signingOut = new WeakMap<
    Request,
    { userId: string; by: 'password_reset' | 'other_devices'; record: boolean }
  >();
  const policy = { ...defaultAuthPolicy, ...options.policy };
  const signInPolicy = options.signInPolicy ?? allowAllSignInPolicy;
  const { db, orgId, otpSender } = options;
  if (options.production && otpSender.developmentOnly) {
    throw new Error('A development OTP sender cannot be used in production');
  }

  const signInRule = policy.signInPerIp;
  const otpHasher = createOtpHasher(options.cipher, orgId);
  const canResetPassword = (phone: string) => isPasswordResetEligible(db, orgId, phone);
  /**
   * Ends a person's calendar address once their sessions are gone. It must never stop them going,
   * so a failure is logged and swallowed; a password reset is refused by the feed's own lookup
   * too, from its audit entry.
   */
  const endFeed = async (userId: string, by: FeedEndedBy, request?: Request) => {
    try {
      await endCalendarFeed(db, self(userId, request), userId, by);
      return true;
    } catch (error) {
      const name = (error as Error).name;
      console.error(`[auth] calendar address not ended: user=${userId} error=${name}`);
      return false;
    }
  };
  /**
   * Neither the record nor the mark could be written: the row itself is removed, which needs
   * neither. If that fails too the database is refusing writes, and nothing else works either.
   */
  const dropFeed = async (userId: string) => {
    try {
      await db
        .delete(calendarFeeds)
        .where(and(eq(calendarFeeds.orgId, orgId), eq(calendarFeeds.userId, userId)));
    } catch (error) {
      const name = (error as Error).name;
      console.error(`[auth] calendar address not removed: user=${userId} error=${name}`);
    }
  };
  const recordSignOut = async (userId: string, by: FeedEndedBy, request?: Request) => {
    try {
      await writeAudit(db, self(userId, request), {
        action: 'auth.sessions_revoked',
        entityType: 'core.user',
        entityId: userId,
        metadata: { by },
      });
      return true;
    } catch (error) {
      const name = (error as Error).name;
      console.error(`[auth] sign-out not recorded: user=${userId} error=${name}`);
      return false;
    }
  };
  /** The person acting on their own login, for the audit. */
  const self = (userId: string, request?: Request) => ({
    kind: 'user' as const,
    orgId,
    userId,
    userType: null,
    active: true,
    grants: [],
    request: {
      ipAddress: request?.headers.get('x-forwarded-for')?.split(',')[0]?.trim(),
      userAgent: request?.headers.get('user-agent') ?? undefined,
    },
  });

  return betterAuth({
    appName: 'SolarHR',
    baseURL: options.baseURL,
    secret: options.secret,
    trustedOrigins: options.trustedOrigins ?? [],
    telemetry: { enabled: false },
    logger: { level: options.production ? 'error' : 'warn' },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        twoFactor: twoFactors,
      },
    }),
    advanced: {
      database: { generateId: 'uuid' },
      cookiePrefix: 'solarhr',
      useSecureCookies: options.production,
      ipAddress: { ipAddressHeaders: options.ipAddressHeaders ?? ['x-forwarded-for'] },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: policy.minPasswordLength,
      // A reset signs the user out everywhere (sessions are deleted in the reset transaction).
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }, request) => {
        const actor = self(user.id, request);
        await writeAudit(db, actor, {
          action: 'auth.password_reset',
          entityType: 'core.user',
          entityId: user.id,
          metadata: { sessionsRevoked: true },
        });
        // The sessions go after this callback: the address is ended after them, not here.
        if (request) {
          signingOut.set(request, { userId: user.id, by: 'password_reset', record: false });
        } else await endFeed(user.id, 'password_reset');
      },
    },
    user: {
      additionalFields: {
        orgId: { type: 'string', required: false, input: false },
        userType: { type: 'string', required: false, input: false },
        status: { type: 'string', required: false, input: false },
      },
    },
    verification: {
      storeIdentifier: 'hashed',
      additionalFields: { orgId: { type: 'string', required: false, input: false } },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customRules: {
        '/phone-number/send-otp': policy.otpSendsPerIp,
        '/phone-number/request-password-reset': policy.otpSendsPerIp,
        '/phone-number/verify': signInRule,
        '/phone-number/reset-password': signInRule,
        '/sign-in/*': signInRule,
        '/two-factor/*': signInRule,
      },
      customStorage: {
        consume: (key, rule) => consumeRateLimit(db, orgId, `ip:${key}`, rule),
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Who is asking, read before their sessions go. The address is ended afterwards, and only
        // when the act went through: a wrong current password ends nothing.
        if (ENDS_OTHER_SESSIONS.has(ctx.path)) {
          const keeps =
            ctx.path === '/change-password' &&
            !(ctx.body as { revokeOtherSessions?: unknown } | undefined)?.revokeOtherSessions;
          const session = keeps ? null : await getSessionFromCtx(ctx);
          if (session && ctx.path === '/revoke-session') {
            // Only another session of one's own counts: an unknown token ends nothing, and ending
            // this session is signing out.
            const token = (ctx.body as { token?: unknown } | undefined)?.token;
            if (typeof token !== 'string' || token === session.session.token) return;
            const [other] = await db
              .select({ id: sessions.id })
              .from(sessions)
              .where(and(eq(sessions.token, token), eq(sessions.userId, session.user.id)));
            if (!other) return;
          }
          if (session) {
            const by = ctx.path === '/change-password' ? 'password_reset' : 'other_devices';
            if (ctx.request) {
              signingOut.set(ctx.request, { userId: session.user.id, by, record: true });
            }
          }
          return;
        }
        // "Trust this device" would let a later sign-in skip the second factor, also after the factor
        // was reset by an administrator: it is not offered, and refused if asked for.
        if (TWO_FACTOR_VERIFY_PATHS.has(ctx.path)) {
          if ((ctx.body as { trustDevice?: unknown } | undefined)?.trustDevice) {
            throw new APIError('BAD_REQUEST', { message: 'errors.auth.trustDeviceOff' });
          }
          return;
        }
        if (ctx.path === VERIFY_PATH) {
          // A number changes only through SolarHR's own screens (unverified, and verified by its
          // owner with their second factor): never by the plugin's "update my number on verify".
          if ((ctx.body as { updatePhoneNumber?: unknown } | undefined)?.updatePhoneNumber) {
            throw new APIError('BAD_REQUEST', { message: 'Invalid OTP', code: 'INVALID_OTP' });
          }
          // Staff never sign in by phone code, and a code must never mark a staff number verified
          // (it may have been typed in by someone else, who would then receive the reset codes).
          // Refused before the plugin's handler, which would otherwise mark it verified first.
          const typed = (ctx.body as { phoneNumber?: unknown } | undefined)?.phoneNumber;
          if (typeof typed === 'string' && (await isStaffNumber(db, orgId, typed))) {
            throw new APIError('BAD_REQUEST', { message: 'Invalid OTP', code: 'INVALID_OTP' });
          }
          return;
        }
        if (!OTP_SEND_PATHS.has(ctx.path)) return;
        // No SMS provider on this site: say so, for every number alike, before any code is made.
        if (otpSender.unavailable) {
          throw new APIError('BAD_REQUEST', { message: 'errors.auth.smsNotSetUp' });
        }
        const phone = (ctx.body as { phoneNumber?: unknown } | undefined)?.phoneNumber;
        if (typeof phone !== 'string' || !PHONE_E164.test(phone)) return;
        const phoneKey = options.cipher.blindIndex(phone, { orgId, kind: 'phone' });
        const { allowed } = await consumeRateLimit(
          db,
          orgId,
          `otp-phone:${phoneKey}`,
          policy.otpSendsPerPhone,
        );
        if (!allowed) {
          throw new APIError('TOO_MANY_REQUESTS', { message: 'errors.auth.otpRateLimited' });
        }
        // Password reset by OTP is for staff who already have a password. For every other number
        // (unknown, candidate, disabled) answer exactly as the plugin answers an unknown number,
        // after the same single lookup, without storing or sending a code.
        if (ctx.path === RESET_REQUEST_PATH && !(await canResetPassword(phone))) {
          return ctx.json({ status: true });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const asked = ctx.request && signingOut.get(ctx.request);
        if (!asked || ctx.context.returned instanceof APIError) return;
        signingOut.delete(ctx.request!);
        // A record of its own, apart from the feed's row: the feed's lookup refuses an address
        // made before it, so nothing depends on ending the feed succeeding.
        // A reset is recorded before its sessions go; the other acts are recorded here.
        const recorded =
          !asked.record || (await recordSignOut(asked.userId, asked.by, ctx.request));
        const ended = await endFeed(asked.userId, asked.by, ctx.request);
        if (!recorded && !ended) await dropFeed(asked.userId);
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({
            data: {
              ...user,
              orgId,
              userType: user.userType === 'staff' ? 'staff' : 'candidate',
              status: 'active',
            },
          }),
          after: async (user) => {
            if (user.userType !== 'candidate') return;
            await assignCandidateRole(db, orgId, user.id);
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            const [user] = await db
              .select({ orgId: users.orgId, userType: users.userType, status: users.status })
              .from(users)
              .where(eq(users.id, session.userId));
            if (!user || user.orgId !== orgId || user.status !== 'active') return false;
            // OTP sign-in is for candidates only; staff use password + TOTP.
            if (user.userType === 'staff' && ctx?.path === '/phone-number/verify') return false;
            const decision = await signInPolicy.check({
              userId: session.userId,
              userType: user.userType,
              path: ctx?.path,
              ipAddress: session.ipAddress ?? null,
              userAgent: session.userAgent ?? null,
            });
            return decision.allow;
          },
          after: async (session, ctx) => {
            await writeAudit(
              db,
              {
                kind: 'user',
                orgId,
                userId: session.userId,
                userType: null,
                active: true,
                grants: [],
                request: {
                  ipAddress: session.ipAddress ?? undefined,
                  userAgent: session.userAgent ?? undefined,
                },
              },
              {
                action: 'auth.sign_in',
                entityType: 'core.user',
                entityId: session.userId,
                metadata: { path: ctx?.path ?? null },
              },
            );
          },
        },
      },
      verification: {
        create: {
          // Phone OTP codes are stored only as a keyed hash (see otp-hash.ts).
          before: async (verification) => ({
            data: {
              ...verification,
              value: hashOtpValue(otpHasher, verification.identifier, verification.value),
              orgId,
            },
          }),
        },
      },
    },
    plugins: [
      phoneNumber({
        otpLength: policy.otpLength,
        expiresIn: policy.otpExpiresInSeconds,
        allowedAttempts: policy.otpAllowedAttempts,
        phoneNumberValidator: (phone) => PHONE_E164.test(phone),
        verifyOTP: createHashedOtpVerifier(otpHasher, policy.otpAllowedAttempts, canResetPassword),
        sendOTP: ({ phoneNumber: phone, code }) =>
          otpSender.send({ phoneNumber: phone, code, purpose: 'verify' }),
        // Only active staff may reset a password by OTP (a new employee sets the first one this way). Anyone else (candidates,
        // disabled users) is treated like an unknown number: same response, no code sent.
        sendPasswordResetOTP: async ({ phoneNumber: phone, code }) => {
          if (!(await canResetPassword(phone))) return;
          await otpSender.send({ phoneNumber: phone, code, purpose: 'password_reset' });
        },
        signUpOnVerification: {
          getTempEmail: (phone) => `${phone.replace(/\D/g, '')}@phone.solarhr.invalid`,
          getTempName: () => 'Candidate',
        },
      }),
      twoFactor({
        issuer: 'SolarHR',
        accountLockout: { enabled: true, ...policy.totpLockout },
      }),
      ...(options.extraPlugins ?? []),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * Active staff in this org with this phone number, VERIFIED by its owner, whether or not they have a
 * password yet: a new employee's login is made without one, and sets the first with the phone code
 * (then the second factor). A number someone else typed in (an administrator's change, an import) is
 * unverified, so the changer can never reset that person's password with a code sent to it.
 * Candidates, unknown or unverified numbers and disabled users are not eligible.
 */
export async function isPasswordResetEligible(
  db: Database,
  orgId: string,
  phone: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.orgId, orgId),
        eq(users.phoneNumber, phone),
        eq(users.phoneNumberVerified, true),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** True when the number belongs to a staff login of this org (in any state). */
async function isStaffNumber(db: Database, orgId: string, phone: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.phoneNumber, phone), eq(users.userType, 'staff')))
    .limit(1);
  return Boolean(row);
}

/** Gives a new candidate the `candidate` role at self scope, if the org has that role. */
async function assignCandidateRole(db: Database, orgId: string, userId: string): Promise<void> {
  const [role] = await db
    .select({ id: roles.id, timezone: orgs.timezone })
    .from(roles)
    .innerJoin(orgs, eq(orgs.id, roles.orgId))
    .where(and(eq(roles.orgId, orgId), eq(roles.key, 'candidate')));
  if (!role) return;
  await db.insert(roleAssignments).values({
    orgId,
    userId,
    roleId: role.id,
    scopeType: 'self',
    effectiveFrom: businessDate(role.timezone),
  });
}
