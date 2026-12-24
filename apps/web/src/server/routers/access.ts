import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  acceptInvitation,
  accessRecord,
  appointFirstAdministrator,
  consumeRateLimit,
  createInvitation,
  createLoginsFor,
  findOrgIdBySlug,
  getAccessChange,
  getEnv,
  hasPermission,
  invitationStatus,
  issueRecoveryLink,
  listAccess,
  listPeopleWithoutLogin,
  listRoles,
  loginState,
  myAccess,
  proposeAccountAction,
  proposeRoleGrant,
  proposeRoleRemoval,
  sendOwnPhoneCode,
  verifyOwnPhone,
  type AccountAction,
} from '@solarhr/core';
import { getOtpSender } from '../auth';
import {
  authedProcedure,
  permissionProcedure,
  publicProcedure,
  router,
  type Context,
} from '../trpc';

/*
 * Users, roles and access administration. Every procedure goes through core's services, which check
 * again that the permission is held org-wide and that nobody acts on their own access; this file
 * checks the shape of the input and that the permission is held at all.
 *
 *   lists, a person's access, login state ........ core.user.manage or core.role.manage
 *   create logins, invitations, account actions ... core.user.manage
 *   give or take away a role, first appointment ... core.role.manage
 *   the roles table ............................... core.role.read
 *   one's own access, verifying one's own number .. signed in staff (second factor enrolled)
 *   one change (to decide it) ...................... its approvers, its proposer, access readers
 *   a recovery's link ............................. the second user who approved it
 *   the invitation screen ......................... public, rate-limited, token only, POST
 */

const id = z.uuid();
const reason = z.string().trim().max(500).nullish();
const token = z.string().min(20).max(100);

/** Staff only: candidates have no access to administer or read. */
const staffProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'staff')
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  return next();
});

/** `core.user.manage` or `core.role.manage` at any scope (the service requires org-wide). */
const accessReader = authedProcedure
  .meta({ permissions: ['core.user.manage', 'core.role.manage'] })
  .use(({ ctx, next }) => {
    if (
      !hasPermission(ctx.actor, 'core.user.manage') &&
      !hasPermission(ctx.actor, 'core.role.manage')
    )
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    return next();
  });

const actions = z.enum([
  'disable',
  'enable',
  'end_sessions',
  'reset_two_factor',
  'change_phone',
  'change_email',
  'recover',
] as const satisfies readonly AccountAction[]);

const userManager = permissionProcedure('core.user.manage');
const roleManager = permissionProcedure('core.role.manage');

const scope = z.discriminatedUnion('scopeType', [
  z.object({ scopeType: z.literal('all') }),
  z.object({ scopeType: z.literal('entity'), scopeRef: id }),
  z.object({ scopeType: z.literal('department'), scopeRef: id }),
]);

/**
 * Thirty tries per quarter of an hour per address, for the screen that takes an invitation's token
 * (an office behind one address may onboard a dozen people at once; a token cannot be guessed).
 */
async function invitationGate(ctx: Pick<Context, 'getDb' | 'request'>): Promise<string> {
  const db = ctx.getDb();
  let orgId: string;
  try {
    orgId = await findOrgIdBySlug(db, getEnv().AUTH_ORG_SLUG);
  } catch {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'errors.access.invitationInvalid' });
  }
  const limit = await consumeRateLimit(db, orgId, `invitation:${ctx.request.ipAddress ?? 'none'}`, {
    window: 900,
    max: 30,
  });
  if (!limit.allowed) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'errors.access.tooManyTries' });
  }
  return orgId;
}

const appUrl = () => getEnv().APP_URL;

export const access = router({
  people: router({
    /** Everyone with a staff login. */
    list: accessReader.query(({ ctx }) => ctx.scope((s) => listAccess(s))),
    /** Current people with no login yet. */
    withoutLogin: userManager.query(({ ctx }) => ctx.scope((s) => listPeopleWithoutLogin(s))),
    get: accessReader
      .input(z.object({ userId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => accessRecord(s, input.userId))),
    state: accessReader
      .input(z.object({ personIds: z.array(id).min(1).max(500) }))
      .query(({ ctx, input }) => ctx.scope((s) => loginState(s, input.personIds))),
  }),
  logins: router({
    create: userManager
      .input(
        z.object({ personIds: z.array(id).min(1).max(200), invite: z.boolean().default(true) }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          createLoginsFor(s, input.personIds, { invite: input.invite, appUrl: appUrl() }),
        ),
      ),
    invite: userManager
      .input(z.object({ userId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => createInvitation(s, input.userId, { appUrl: appUrl() })),
      ),
  }),
  account: router({
    act: userManager
      .input(
        z.object({
          userId: id,
          action: actions,
          value: z.string().trim().max(200).nullish(),
          reason,
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          proposeAccountAction(s, {
            userId: input.userId,
            action: input.action,
            value: input.value ?? null,
            reason: input.reason ?? null,
          }),
        ),
      ),
    /** The link of a recovery, once, to the second user who approved it. */
    recoveryLink: staffProcedure
      .input(z.object({ changeId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => issueRecoveryLink(s, input.changeId, { appUrl: appUrl() })),
      ),
  }),
  roles: router({
    list: permissionProcedure('core.role.read').query(({ ctx }) => ctx.scope((s) => listRoles(s))),
    grant: roleManager
      .input(z.object({ userId: id, roleKey: z.string().min(1).max(60), scope, reason }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          proposeRoleGrant(s, {
            userId: input.userId,
            roleKey: input.roleKey,
            scope: input.scope,
            reason: input.reason ?? null,
          }),
        ),
      ),
    remove: roleManager
      .input(z.object({ userId: id, assignmentId: id, reason }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          proposeRoleRemoval(s, {
            userId: input.userId,
            assignmentId: input.assignmentId,
            reason: input.reason ?? null,
          }),
        ),
      ),
    /** The first administrator appoints one further administrator alone, once. */
    appointFirst: roleManager
      .input(z.object({ userId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => appointFirstAdministrator(s, input.userId))),
  }),
  changes: router({
    /** One change, for the screen where its second user decides it (approvers, proposer, readers). */
    get: staffProcedure
      .input(z.object({ changeId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => getAccessChange(s, input.changeId))),
  }),
  /** One's own phone number, verified by a code sent to it (signed in, second factor enrolled). */
  phone: router({
    sendCode: staffProcedure.mutation(({ ctx }) =>
      ctx.scope((s) => sendOwnPhoneCode(s, { sender: getOtpSender() })),
    ),
    verify: staffProcedure
      .input(
        z.object({
          code: z
            .string()
            .trim()
            .regex(/^\d{6}$/),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        // Answered, then thrown after the transaction committed: a wrong code's try is kept.
        const result = await ctx.scope((s) => verifyOwnPhone(s, input.code));
        if (!result.verified) throw new TRPCError({ code: 'CONFLICT', message: result.error });
        return result;
      }),
  }),
  mine: staffProcedure.query(({ ctx }) => ctx.scope((s) => myAccess(s))),
  invitation: router({
    /** A mutation (POST), never a query: a query would put the token in the address of the request. */
    check: publicProcedure.input(z.object({ token })).mutation(async ({ ctx, input }) => {
      const orgId = await invitationGate(ctx);
      return invitationStatus(ctx.getDb(), orgId, input.token);
    }),
    accept: publicProcedure
      .input(z.object({ token, password: z.string().min(1).max(200) }))
      .mutation(async ({ ctx, input }) => {
        const orgId = await invitationGate(ctx);
        return acceptInvitation(ctx.getDb(), orgId, {
          token: input.token,
          password: input.password,
          request: ctx.request,
        });
      }),
  }),
});
