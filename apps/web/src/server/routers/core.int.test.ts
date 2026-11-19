import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { createAuth, createDevOtpSender, getFieldCipher, type Auth } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  TEST_PASSWORD,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { eq, sql } from '@solarhr/db/orm';
import { auditLog, orgs } from '@solarhr/db';
import { createContextFactory } from '../context';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
const BASE = 'http://localhost:3000';

/** tRPC procedures over a real seeded database, with the session injected or from a real cookie. */
describe.skipIf(!gate.available)('core tRPC procedures (database)', { timeout: 30_000 }, () => {
  let t: SeededTestDatabase;
  let otherOrgId: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    // Most tests are about permissions, not MFA; one test turns the requirement back on.
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    const [other] = await t.client.db
      .insert(orgs)
      .values({ slug: 'other', name: 'Other (invented)', timezone: 'Asia/Kolkata' })
      .returning();
    otherOrgId = other!.id;
  }, 120_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const as = (key: string, overrides: Partial<SessionUser> = {}) =>
    createCaller(
      contextFor({
        userId: t.userId(key),
        orgId: t.orgId,
        userType: key === 'candidate' ? 'candidate' : 'staff',
        twoFactorEnabled: false,
        ...overrides,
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

  it('rejects signed-out callers', async () => {
    expect(await code(createCaller(contextFor(null)).me.get())).toBe('UNAUTHORIZED');
  });

  it('requires staff to enrol TOTP when the org demands it', async () => {
    await t.client.db.update(orgs).set({ requireStaffMfa: true }).where(eq(orgs.id, t.orgId));
    try {
      expect(await code(as('hradmin').me.get())).toBe('FORBIDDEN');
      expect(await code(as('hradmin', { twoFactorEnabled: true }).me.get())).toBe('OK');
      expect(await code(as('candidate').me.get())).toBe('OK'); // candidates use OTP only
    } finally {
      await t.client.db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    }
  });

  it('exposes the actor’s grants', async () => {
    const me = await as('hrexec').me.get();
    expect(me.grants).toContainEqual({
      permission: 'core.user.read',
      scopeType: 'entity',
      scopeRef: t.id('entity:DHE'),
      role: 'hr_executive',
    });
  });

  it('checks permissions on the server and audits mutations', async () => {
    expect(await code(as('employee').org.departments.create({ code: 'X', name: 'X' }))).toBe(
      'FORBIDDEN',
    );
    const created = await as('hradmin').org.departments.create({ code: 'RND', name: 'Research' });
    const [entry] = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, created.id));
    expect(entry).toMatchObject({
      action: 'create',
      actorUserId: t.userId('hradmin'),
      requestId: 'test-request',
      ipAddress: '10.1.1.1',
    });
    const activity = await as('hradmin').audit.activity({
      entityType: 'core.department',
      entityId: created.id,
    });
    expect(activity.map((row) => row.action)).toEqual(['create']);
  });

  it('denies department changes without the manage permission', async () => {
    // The hiring manager (department ENG) also holds org-wide reference reads via "employee".
    expect(
      await code(as('manager').org.departments.update({ id: t.id('department:FIN'), name: 'X' })),
    ).toBe('FORBIDDEN');
  });

  it('masks bank numbers in lists and audits reveals', async () => {
    const accounts = await as('payroll').org.bankAccounts.list();
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).not.toHaveProperty('accountNumberEnc');
    expect(accounts.map((a) => a.accountNumberMasked).sort()).toEqual(['XXXXXX2333', 'XXXXXX5666']);

    const hrexecAccounts = await as('hrexec').org.bankAccounts.list();
    expect(hrexecAccounts.map((a) => a.legalEntityId)).toEqual([t.id('entity:DHE')]);
    expect(await code(as('employee').org.bankAccounts.list())).toBe('FORBIDDEN');

    const revealed = await as('payroll').org.bankAccounts.revealNumber({
      id: t.id('bank:DHE'),
      reason: 'bank file check',
    });
    expect(revealed.accountNumber).toBe('000111222333');
    expect(
      await code(
        as('hrexec').org.bankAccounts.revealNumber({ id: t.id('bank:DHE'), reason: 'curious' }),
      ),
    ).toBe('FORBIDDEN');
    const reveals = await t.client.db.select().from(auditLog).where(eq(auditLog.action, 'reveal'));
    expect(reveals).toHaveLength(1);
  });

  it('never shows another org’s rows', async () => {
    await t.client.db.execute(
      sql`insert into departments (org_id, code, name) values (${otherOrgId}, 'HIDDEN', 'Hidden')`,
    );
    const names = (await as('admin').org.departments.list()).map((d) => d.name);
    expect(names).not.toContain('Hidden');
    // A session claiming another org does not resolve to a user there.
    expect(await code(as('admin', { orgId: otherOrgId }).org.departments.list())).toBe(
      'UNAUTHORIZED',
    );
  });

  it('treats a disabled user’s live session as signed out', async () => {
    await t.client.db.execute(
      sql`update users set status = 'disabled' where id = ${t.userId('interviewer')}`,
    );
    expect(await code(as('interviewer').me.get())).toBe('UNAUTHORIZED');
  });

  it('resolves the session from a real Better Auth cookie', async () => {
    const auth: Auth = createAuth({
      db: t.client.db,
      orgId: t.orgId,
      baseURL: BASE,
      secret: 'test-secret-test-secret-test-secret-123',
      production: false,
      otpSender: createDevOtpSender({ log: false }),
      cipher: getFieldCipher(),
    });
    const response = await auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: BASE,
          'x-forwarded-for': '10.2.2.2',
        },
        body: JSON.stringify({ email: t.email('director'), password: TEST_PASSWORD }),
      }),
    );
    expect(response.status).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const createContext = createContextFactory({
      getDb: () => t.client,
      getAuth: async () => auth,
    });
    const caller = createCaller(
      createContext({ req: new Request(`${BASE}/api/trpc/me.get`, { headers: { cookie } }) }),
    );
    expect((await caller.me.get()).userId).toBe(t.userId('director'));
    const anonymous = createCaller(createContext({ req: new Request(`${BASE}/api/trpc/me.get`) }));
    expect(await code(anonymous.me.get())).toBe('UNAUTHORIZED');
  });
});
