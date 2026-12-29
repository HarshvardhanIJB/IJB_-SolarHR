import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { DEVICE_LOG_FORMATS } from '@solarhr/module-attendance';
import { grantRole, seedAttendanceForTest } from '@solarhr/module-attendance/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'devices.formats': (c) => c.devices.formats(),
  'devices.list': (c) => c.devices.list(),
  'devices.get': (c) => c.devices.get({ deviceId: ID }),
  'devices.sites': (c) => c.devices.sites(),
  'devices.save': (c) =>
    c.devices.save({
      id: ID,
      name: 'Router test gate',
      locationId: ID,
      timeZone: 'Asia/Kolkata',
      format: 'attlog',
      definition: DEVICE_LOG_FORMATS[0]!.definition,
      directionRule: 'alternate',
      repeatSeconds: 60,
      active: true,
    }),
  'devices.people': (c) => c.devices.people(),
  'devices.users': (c) => c.devices.users({ deviceId: ID }),
  'devices.mapUser': (c) => c.devices.mapUser({ deviceId: ID, deviceUserId: '12', personId: ID }),
  'devices.imports': (c) => c.devices.imports({ deviceId: ID }),
  'devices.preview': (c) => c.devices.preview({ deviceId: ID }),
  'devices.run': (c) => c.devices.run({ deviceId: ID }),
  'devices.onlyDays': (c) => c.devices.onlyDays({ from: '2026-11-01', to: '2026-11-30' }),
  'devices.origin': (c) => c.devices.origin({ punchId: ID }),
  'devices.pending': (c) => c.devices.pending(),
  'devices.confirmation': (c) => c.devices.confirmation({ deviceId: ID, confirmationId: ID }),
  'devices.confirmed': (c) => c.devices.confirmed({ deviceId: ID, confirmationId: ID }),
  'devices.rejected': (c) => c.devices.rejected({ deviceId: ID }),
  'devices.releaseRejected': (c) => c.devices.releaseRejected({ deviceId: ID, confirmationId: ID }),
  'devices.clearStale': (c) => c.devices.clearStale({ deviceId: ID }),
  'devices.worseDays': (c) => c.devices.worseDays(),
  'devices.settings': (c) => c.devices.settings(),
  'devices.saveSettings': (c) => c.devices.saveSettings({ confirmOlderThanDays: 45 }),
  'devices.requestRule': (c) => c.devices.requestRule({ confirmPunchedDays: false }),
};

const READ = [
  'formats',
  'list',
  'get',
  'users',
  'imports',
  'onlyDays',
  'origin',
  'worseDays',
  'settings',
  'confirmed',
  'rejected',
];

/** Who may call what (a login also has `origin` wherever it may read attendance records). */
const MAY: Record<string, string[]> = {
  hradmin: Object.keys(calls).map((k) => k.slice('devices.'.length)),
  hrexec: [...READ, 'preview', 'run', 'pending', 'confirmation', 'releaseRejected'],
  manager: ['origin'],
  employee: ['origin'],
  director: ['origin'],
};

describe.skipIf(!gate.available)('devices router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedAttendanceForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'manager', 'hiring_manager');
  }, 180_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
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
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('devices.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers and candidates everywhere', async () => {
    const signedOut = createCaller(contextFor(null));
    const candidate = as('candidate');
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
      expect(await code(calls[path]!(candidate)), path).toBe('FORBIDDEN');
    }
  });

  for (const who of Object.keys(MAY)) {
    it(`lets ${who} call what the role allows and nothing else`, async () => {
      const caller = as(who);
      for (const path of paths()) {
        const allowed = MAY[who]!.includes(path.slice('devices.'.length));
        const got = await code(calls[path]!(caller));
        // An id that is no record is "not found", never "forbidden".
        if (allowed) expect(got, path).not.toBe('FORBIDDEN');
        else expect(got, path).toBe('FORBIDDEN');
      }
    });
  }
});
