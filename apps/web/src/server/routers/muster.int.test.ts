import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { DEFAULT_DAY_CODES } from '@solarhr/module-attendance';
import { grantRole } from '@solarhr/module-payroll-run/testing';
import { seedStatutoryForTest } from '@solarhr/module-statutory/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'dayCodes.list': (c) => c.dayCodes.list(),
  'dayCodes.save': (c) =>
    c.dayCodes.save({ effectiveFrom: '2031-01-01', codes: [...DEFAULT_DAY_CODES] }),
  'lateArrivals.review': (c) => c.lateArrivals.review({ month: '2026-08' }),
  'lateArrivals.confirm': (c) =>
    c.lateArrivals.confirm({ personId: ID, month: '2026-08', ordinal: 1 }),
  'lateArrivals.dismiss': (c) =>
    c.lateArrivals.dismiss({ personId: ID, month: '2026-08', ordinal: 1, reason: 'Router test' }),
  'lateArrivals.confirmMany': (c) =>
    c.lateArrivals.confirmMany({ decisions: [{ personId: ID, month: '2026-08', ordinal: 1 }] }),
  'lateArrivals.reverse': (c) =>
    c.lateArrivals.reverse({ personId: ID, month: '2026-08', ordinal: 1, reason: 'Router test' }),
  'muster.entities': (c) => c.muster.entities(),
  'muster.periods': (c) => c.muster.periods({ legalEntityId: ID }),
  'muster.codes': (c) => c.muster.codes({ asOf: '2026-08-31' }),
  'muster.layouts': (c) => c.muster.layouts(),
  'muster.preview': (c) =>
    c.muster.preview({ legalEntityId: ID, periodId: ID, layoutKey: 'router_test' }),
  'muster.tryLayout': (c) =>
    c.muster.tryLayout({ legalEntityId: ID, periodId: ID, definition: {} }),
  'muster.saveLayout': (c) =>
    c.muster.saveLayout({ key: 'router_test', name: 'Router test', definition: {} }),
  'muster.request': (c) =>
    c.muster.request({ legalEntityId: ID, periodId: ID, layoutKey: 'router_test', format: 'xlsx' }),
  'muster.files': (c) => c.muster.files({ legalEntityId: ID }),
  'muster.download': (c) => c.muster.download({ fileId: ID }),
  'muster.saveNote': (c) =>
    c.muster.saveNote({
      legalEntityId: ID,
      periodId: ID,
      personId: ID,
      field: 'remarks',
      value: 'Router test',
    }),
};

const MUSTER_READ = [
  'muster.entities',
  'muster.periods',
  'muster.codes',
  'muster.layouts',
  'muster.preview',
  'muster.request',
  'muster.files',
  'muster.download',
];

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [
    'dayCodes.list',
    'lateArrivals.review',
    'lateArrivals.confirm',
    'lateArrivals.confirmMany',
    'lateArrivals.dismiss',
  ],
  hrexec: ['dayCodes.list', 'lateArrivals.review', ...MUSTER_READ, 'muster.saveNote'],
  payroll: ['dayCodes.list', 'lateArrivals.review', ...MUSTER_READ],
  hradmin: Object.keys(calls),
  director: ['dayCodes.list', 'lateArrivals.review'],
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)(
  'day codes, late arrivals and muster permissions (database)',
  () => {
    let t: SeededTestDatabase;

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await t.client.db.update(orgs).set({ requireStaffMfa: false });
      await seedStatutoryForTest(t);
      await grantRole(t, 'employee', 'employee');
      await grantRole(t, 'manager', 'hiring_manager');
      await grantRole(t, 'hrexec', 'hr_executive');
      await grantRole(t, 'payroll', 'payroll');
      await grantRole(t, 'hradmin', 'hr_admin');
      await grantRole(t, 'director', 'director');
    }, 240_000);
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
      Object.keys(appRouter._def.procedures).filter((k) =>
        /^(dayCodes|lateArrivals|muster)\./.test(k),
      );

    it('has a permission case for every procedure', () => {
      expect(paths().sort()).toEqual(Object.keys(calls).sort());
    });

    it('refuses signed-out callers and candidates on every procedure', async () => {
      const signedOut = createCaller(contextFor(null));
      const candidate = as('candidate');
      for (const path of paths()) {
        expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
        expect(await code(calls[path]!(candidate)), path).toBe('FORBIDDEN');
      }
    });

    it('lets each role call only its own procedures', async () => {
      for (const [role, may] of Object.entries(MAY)) {
        const caller = as(role);
        for (const path of paths()) {
          const result = await code(calls[path]!(caller));
          if (may.includes(path)) expect(result, `${role} ${path}`).not.toBe('FORBIDDEN');
          else expect(result, `${role} ${path}`).toBe('FORBIDDEN');
        }
      }
    });
  },
);
