import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedGoLiveForTest } from '@solarhr/module-go-live/testing';
import { seedOpeningPay } from '@solarhr/module-opening-pay/seed';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'openingPay.overview': (c) => c.openingPay.overview(),
  'openingPay.person': (c) => c.openingPay.person({ personId: ID }),
  'openingPay.batch': (c) => c.openingPay.batch({ batchId: ID }),
  'openingPay.template': (c) => c.openingPay.template(),
  'openingPay.upload': (c) => c.openingPay.upload({ fileName: 'x.xlsx', contentBase64: 'AAAA' }),
  'openingPay.submit': (c) => c.openingPay.submit({ batchId: ID }),
  'openingPay.discard': (c) => c.openingPay.discard({ batchId: ID }),
  'openingPay.noEarlierPay': (c) =>
    c.openingPay.noEarlierPay({ personIds: [ID], reason: 'Nothing was paid.' }),
  'openingPay.setTolerance': (c) => c.openingPay.setTolerance({ percent: 5 }),
  'openingPay.saveReturns': (c) => c.openingPay.saveReturns({ batchId: ID, figures: [] }),
  'openingPay.progress': (c) => c.openingPay.progress(),
};

const PAYROLL = Object.keys(calls).filter((path) => path !== 'openingPay.progress');

/** Who may call what; everyone else is FORBIDDEN. Payroll alone reads and brings in figures. */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  director: [],
  hrexec: [],
  payroll: [...PAYROLL, 'openingPay.progress'],
  // The go-live checklist's card (names and counts, no amount) and nothing else.
  hradmin: ['openingPay.progress'],
  // The administrator holds every permission but not the salary reveal: who is accounted for, only.
  admin: ['openingPay.progress', 'openingPay.overview'],
};

describe.skipIf(!gate.available)('opening pay router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedGoLiveForTest(t);
    await seedOpeningPay(t.client.db, t.orgId);
  }, 600_000);
  afterAll(() => t?.drop());

  const caller = (user: SessionUser | null) =>
    createCaller({
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => user,
      request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
    } satisfies Context);
  const as = (key: string) =>
    caller({
      userId: t.userId(key),
      orgId: t.orgId,
      userType: key === 'candidate' ? 'candidate' : 'staff',
      twoFactorEnabled: true,
    });
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('openingPay.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers and candidates on every procedure', async () => {
    for (const path of paths()) {
      expect(await code(calls[path]!(caller(null))), path).toBe('UNAUTHORIZED');
      expect(await code(calls[path]!(as('candidate'))), path).toBe('FORBIDDEN');
    }
  });

  for (const who of Object.keys(MAY)) {
    it(`lets ${who} call what the role allows and nothing else`, async () => {
      const wrong: string[] = [];
      for (const path of paths()) {
        const result = await code(calls[path]!(as(who)));
        const allowed = MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }
});
