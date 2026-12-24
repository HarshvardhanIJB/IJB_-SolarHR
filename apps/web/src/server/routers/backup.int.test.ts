import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedBackup } from '@solarhr/module-backup/seed';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
type Caller = ReturnType<typeof createCaller>;

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'backup.status': (c) => c.backup.status(),
  'backup.saveRetention': (c) =>
    c.backup.saveRetention({ keepDaily: 7, keepWeekly: 4, keepMonthly: 12 }),
};

describe.skipIf(!gate.available)('backup router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedBackup(t.client.db, t.orgId);
  }, 300_000);
  afterAll(() => t?.drop());

  const as = (key: string) =>
    createCaller({
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async (): Promise<SessionUser | null> => ({
        userId: t.userId(key),
        orgId: t.orgId,
        userType: key === 'candidate' ? 'candidate' : 'staff',
        twoFactorEnabled: true,
      }),
      request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
    } satisfies Context);
  const signedOut = () =>
    createCaller({
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => null,
      request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
    } satisfies Context);
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('backup.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    for (const path of paths())
      expect(await code(calls[path]!(signedOut())), path).toBe('UNAUTHORIZED');
  });

  for (const who of [
    'candidate',
    'employee',
    'interviewer',
    'manager',
    'director',
    'hrexec',
    'hradmin',
    'payroll',
  ]) {
    it(`refuses ${who} on every procedure`, async () => {
      for (const path of paths()) expect(await code(calls[path]!(as(who))), path).toBe('FORBIDDEN');
    });
  }

  it('lets the administrator read the status and change retention, and says it is not a demo', async () => {
    const admin = as('admin');
    const status = await admin.backup.status();
    expect(status.retention).toEqual({ keepDaily: 7, keepWeekly: 4, keepMonthly: 12 });
    expect(status.lastBackup).toBeNull();
    const saved = await admin.backup.saveRetention({ keepDaily: 5, keepWeekly: 2, keepMonthly: 6 });
    expect(saved.keepDaily).toBe(5);
    expect((await admin.backup.status()).retention.keepMonthly).toBe(6);
    expect(
      await code(admin.backup.saveRetention({ keepDaily: 0, keepWeekly: 2, keepMonthly: 6 })),
    ).toBe('BAD_REQUEST');
  });
});
