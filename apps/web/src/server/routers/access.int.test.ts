import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { eq } from '@solarhr/db/orm';
import {
  employments,
  orgs,
  people,
  positions,
  roleAssignments,
  rolePermissions,
  roles,
} from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const TOKEN = 'not-a-real-invitation-token-0001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'access.people.list': (c) => c.access.people.list(),
  'access.people.withoutLogin': (c) => c.access.people.withoutLogin(),
  'access.people.get': (c) => c.access.people.get({ userId: ID }),
  'access.people.state': (c) => c.access.people.state({ personIds: [ID] }),
  'access.logins.create': (c) => c.access.logins.create({ personIds: [ID], invite: false }),
  'access.logins.invite': (c) => c.access.logins.invite({ userId: ID }),
  'access.account.act': (c) => c.access.account.act({ userId: ID, action: 'end_sessions' }),
  'access.account.recoveryLink': (c) => c.access.account.recoveryLink({ changeId: ID }),
  'access.roles.list': (c) => c.access.roles.list(),
  'access.roles.grant': (c) =>
    c.access.roles.grant({ userId: ID, roleKey: 'employee', scope: { scopeType: 'all' } }),
  'access.roles.remove': (c) => c.access.roles.remove({ userId: ID, assignmentId: ID }),
  'access.roles.appointFirst': (c) => c.access.roles.appointFirst({ userId: ID }),
  'access.changes.get': (c) => c.access.changes.get({ changeId: ID }),
  'access.mine': (c) => c.access.mine(),
  'access.phone.sendCode': (c) => c.access.phone.sendCode(),
  'access.phone.verify': (c) => c.access.phone.verify({ code: '123456' }),
  'access.invitation.check': (c) => c.access.invitation.check({ token: TOKEN }),
  'access.invitation.accept': (c) =>
    c.access.invitation.accept({ token: TOKEN, password: 'whatever-it-is-long' }),
};

/** Open to anyone, signed in or not: the screen that takes an invitation's token. */
const PUBLIC = ['access.invitation.check', 'access.invitation.accept'];
/** Every staff member: their own access, and the reads a change's approver needs (scoped inside). */
const OWN = [
  'access.mine',
  'access.changes.get',
  'access.account.recoveryLink',
  'access.phone.sendCode',
  'access.phone.verify',
];
const READ = ['access.people.list', 'access.people.get', 'access.people.state'];
const USERS = [
  'access.people.withoutLogin',
  'access.logins.create',
  'access.logins.invite',
  'access.account.act',
];
const ROLES = ['access.roles.grant', 'access.roles.remove', 'access.roles.appointFirst'];

/**
 * What an allowed call answers with these minimal inputs: the work was done (OK), or the service
 * refused on the record (NOT_FOUND for an id that is not one; CONFLICT for a seeded login with no
 * second factor yet, which may not verify a number). Never FORBIDDEN, and never an internal error.
 */
const OUTCOME: Record<string, string> = {
  'access.people.list': 'OK',
  'access.people.withoutLogin': 'OK',
  'access.people.get': 'NOT_FOUND',
  'access.people.state': 'OK',
  'access.logins.create': 'OK',
  'access.logins.invite': 'NOT_FOUND',
  'access.account.act': 'NOT_FOUND',
  'access.account.recoveryLink': 'NOT_FOUND',
  'access.roles.list': 'OK',
  'access.roles.grant': 'NOT_FOUND',
  'access.roles.remove': 'NOT_FOUND',
  'access.roles.appointFirst': 'NOT_FOUND',
  'access.changes.get': 'NOT_FOUND',
  'access.mine': 'OK',
  'access.phone.sendCode': 'CONFLICT',
  'access.phone.verify': 'CONFLICT',
  'access.invitation.check': 'OK',
  'access.invitation.accept': 'NOT_FOUND',
};

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  payroll: [],
  hrexec: [],
  director: ['access.roles.list'],
  hradmin: [...READ, ...USERS, 'access.roles.list'],
  admin: [...READ, ...USERS, ...ROLES, 'access.roles.list'],
};

describe.skipIf(!gate.available)('access router (database)', () => {
  let t: SeededTestDatabase;
  let address = 0;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
  }, 300_000);
  afterAll(() => t?.drop());

  // Each caller comes from its own address: the invitation screen counts tries per address.
  const contextFor = (session: SessionUser | null): Context => {
    address += 1;
    return {
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => session,
      request: { requestId: 'test-request', ipAddress: `10.9.${address >> 8}.${address & 255}` },
    };
  };
  const asUser = (userId: string, twoFactorEnabled = true) =>
    createCaller(contextFor({ userId, orgId: t.orgId, userType: 'staff', twoFactorEnabled }));
  const as = (key: string) =>
    createCaller(
      contextFor({
        userId: t.userId(key),
        orgId: t.orgId,
        userType: key === 'candidate' ? 'candidate' : 'staff',
        twoFactorEnabled: true,
      }),
    );
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('access.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure but the invitation screen', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      const result = await code(calls[path]!(signedOut));
      if (PUBLIC.includes(path)) expect(result, path).not.toBe('UNAUTHORIZED');
      else expect(result, path).toBe('UNAUTHORIZED');
    }
  });

  it('refuses a candidate everything but the invitation screen', async () => {
    const caller = as('candidate');
    for (const path of paths()) {
      const result = await code(calls[path]!(caller));
      expect(result === 'FORBIDDEN', path).toBe(!PUBLIC.includes(path));
    }
  });

  for (const who of Object.keys(MAY)) {
    it(`lets ${who} call what the role allows and nothing else`, async () => {
      const caller = as(who);
      const wrong: string[] = [];
      for (const path of paths()) {
        const result = await code(calls[path]!(caller));
        const allowed = PUBLIC.includes(path) || OWN.includes(path) || MAY[who]!.includes(path);
        const expected = allowed ? OUTCOME[path] : 'FORBIDDEN';
        if (result !== expected) wrong.push(`${path} -> ${result}, expected ${expected}`);
      }
      expect(wrong).toEqual([]);
    });
  }

  it('has an expected outcome for every procedure', () => {
    expect(Object.keys(OUTCOME).sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses access administration to someone who holds it below the whole organisation', async () => {
    // A role with core.user.manage and core.role.manage, given to the manager for one department only.
    const db = t.client.db;
    const [role] = await db
      .insert(roles)
      .values({ orgId: t.orgId, key: 'department_access_test', name: 'Department access (test)' })
      .returning({ id: roles.id });
    await db.insert(rolePermissions).values([
      { orgId: t.orgId, roleId: role!.id, permission: 'core.user.manage' },
      { orgId: t.orgId, roleId: role!.id, permission: 'core.role.manage' },
    ]);
    await db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: t.userId('manager'),
      roleId: role!.id,
      scopeType: 'department',
      scopeRef: t.id('department:ENG'),
      effectiveFrom: '2024-04-01',
    });
    const caller = as('manager');
    for (const path of [...READ, ...USERS, ...ROLES]) {
      expect(await code(calls[path]!(caller)), path).toBe('FORBIDDEN');
    }
  });

  it('makes a login for an imported person whose invitation works once, then holds them at the second factor', async () => {
    const db = t.client.db;
    const [seat] = await db
      .insert(positions)
      .values({ orgId: t.orgId, code: 'ACCESS-ROUTER-1' })
      .returning({ id: positions.id });
    const [person] = await db
      .insert(people)
      .values({
        orgId: t.orgId,
        fullName: 'Nisha Router-Import',
        workEmail: 'nisha.router@demo.solarhr.test',
      })
      .returning({ id: people.id });
    await db.insert(employments).values({
      orgId: t.orgId,
      personId: person!.id,
      positionId: seat!.id,
      startDate: '2024-04-01',
    });

    const [made] = await as('admin').access.logins.create({
      personIds: [person!.id],
      invite: true,
    });
    if (made?.status !== 'created' || !made.invitation?.token) throw new Error('no invitation');
    const token = made.invitation.token;
    const visitor = createCaller(contextFor(null));
    expect(await visitor.access.invitation.check({ token })).toMatchObject({
      state: 'valid',
      name: 'Nisha Router-Import',
    });
    expect(await code(visitor.access.invitation.accept({ token, password: 'short' }))).toBe(
      'BAD_REQUEST',
    );
    await visitor.access.invitation.accept({ token, password: 'nisha-picks-a-long-one' });
    expect(
      await code(visitor.access.invitation.accept({ token, password: 'nisha-picks-again-x' })),
    ).toBe('CONFLICT');
    expect((await visitor.access.invitation.check({ token })).state).toBe('used');

    // Signed in without a second factor: every procedure asks for enrolment first.
    await db.update(orgs).set({ requireStaffMfa: true }).where(eq(orgs.id, t.orgId));
    try {
      await expect(asUser(made.userId, false).access.mine()).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'errors.auth.mfaEnrolmentRequired',
      });
    } finally {
      await db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    }
    const mine = await asUser(made.userId).access.mine();
    expect(mine.createdBy).toBe('Meera Demo-Kulkarni');
    expect(mine.firstUsedAt).not.toBeNull();
    expect(mine.roles.map((r) => r.roleKey)).toEqual(['employee']);
  });
});
