import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, createAuthMiddleware } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { and, eq, like } from '@solarhr/db/orm';
import { users, type Database } from '@solarhr/db';
import { z } from 'zod';
import type { OtpMessage, OtpSender } from './otp-sender';

/*
 * Demo mode (hosted dev site with invented data only). Everything here is added to a deployment
 * only when DEMO_MODE=true; with it off, none of it is constructed and none of it is reachable:
 *   - `createDemoOtpSender`: phone codes are kept in memory for the next response instead of being
 *     sent; the response to the code request carries `demoCode` so the screen can show it.
 *   - `/demo/sign-in`: signs in one of the seeded demo people (invented users on the demo mail
 *     domain) without a password. Real accounts cannot be signed into this way.
 * Nothing in this file contacts anything outside the process.
 */

export const DEMO_EMAIL_DOMAIN = 'demo.solarhr.test';

/** The seeded demo people in the order the "sign in as" panel lists them. */
export const DEMO_PEOPLE_ORDER = [
  'hradmin',
  'hrexec',
  'payroll',
  // Added by the demo story (packages/modules/demo): the second payroll person (maker and checker),
  // IT support, office administration and a former employee (the leaver, whose sign-in keeps only
  // their own exit, payslips and settlement). Listed only when the story has made them.
  'payrollexec',
  'manager',
  'employee',
  'director',
  'admin',
  'interviewer',
  'itsupport',
  'officeadmin',
  'former',
  'candidate',
] as const;
export type DemoPersonKey = (typeof DEMO_PEOPLE_ORDER)[number];

export interface DemoPerson {
  key: DemoPersonKey;
  name: string;
  userType: 'staff' | 'candidate';
}

/** Seeded demo people present in this organisation, in panel order. */
export async function listDemoPeople(db: Database, orgId: string): Promise<DemoPerson[]> {
  const rows = await db
    .select({ email: users.email, name: users.name, userType: users.userType })
    .from(users)
    .where(
      and(
        eq(users.orgId, orgId),
        eq(users.status, 'active'),
        like(users.email, `%@${DEMO_EMAIL_DOMAIN}`),
      ),
    );
  const byKey = new Map(rows.map((row) => [row.email.split('@')[0], row]));
  const people: DemoPerson[] = [];
  for (const key of DEMO_PEOPLE_ORDER) {
    const row = byKey.get(key);
    if (row) {
      people.push({
        key,
        name: row.name,
        userType: row.userType === 'staff' ? 'staff' : 'candidate',
      });
    }
  }
  return people;
}

export interface DemoOtpSender extends OtpSender {
  /** The latest code for a number, handed out once. */
  take(phoneNumber: string): string | undefined;
}

/** Keeps each code in memory (never sent, never logged) until the response that shows it. */
export function createDemoOtpSender(): DemoOtpSender {
  const latest = new Map<string, OtpMessage>();
  return {
    // Not a development sender: it is the demo deployment's own, and production allows it.
    developmentOnly: false,
    async send(message) {
      latest.set(message.phoneNumber, message);
    },
    take(phoneNumber) {
      const message = latest.get(phoneNumber);
      latest.delete(phoneNumber);
      return message?.code;
    },
  };
}

const CODE_PATHS = new Set(['/phone-number/send-otp', '/phone-number/request-password-reset']);

export function demoPlugin(options: {
  db: Database;
  orgId: string;
  sender: DemoOtpSender;
}): BetterAuthPlugin {
  const { db, orgId, sender } = options;
  return {
    id: 'solarhr-demo',
    endpoints: {
      demoSignIn: createAuthEndpoint(
        '/demo/sign-in',
        { method: 'POST', body: z.object({ key: z.enum(DEMO_PEOPLE_ORDER) }) },
        async (ctx) => {
          const [user] = await db
            .select()
            .from(users)
            .where(
              and(
                eq(users.orgId, orgId),
                eq(users.status, 'active'),
                eq(users.email, `${ctx.body.key}@${DEMO_EMAIL_DOMAIN}`),
              ),
            )
            .limit(1);
          if (!user) throw new APIError('NOT_FOUND', { message: 'demo.person.notFound' });
          // Runs the same session rules as any sign-in (disabled users, policy, audit entry).
          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session) throw new APIError('FORBIDDEN', { message: 'demo.person.refused' });
          await setSessionCookie(ctx, { session, user });
          return ctx.json({
            ok: true as const,
            redirect: user.userType === 'staff' ? '/staff' : '/candidate',
          });
        },
      ),
    },
    hooks: {
      after: [
        {
          matcher: (context) => CODE_PATHS.has(context.path ?? ''),
          handler: createAuthMiddleware(async (ctx) => {
            const phone = (ctx.body as { phoneNumber?: unknown } | undefined)?.phoneNumber;
            const returned = ctx.context.returned;
            if (typeof phone !== 'string' || !returned || typeof returned !== 'object') return;
            if (returned instanceof Response || returned instanceof Error) return;
            const code = sender.take(phone);
            if (!code) return;
            return ctx.json({ ...(returned as Record<string, unknown>), demoCode: code });
          }),
        },
      ],
    },
  };
}
