import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedGoLiveForTest } from '@solarhr/module-go-live/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'goLive.checklist': (c) => c.goLive.checklist(),
  'goLive.reconciliation': (c) => c.goLive.reconciliation(),
  'goLive.batches': (c) => c.goLive.batches(),
  'goLive.batch': (c) => c.goLive.batch({ batchId: ID }),
  'goLive.template': (c) => c.goLive.template({ specKey: 'leave.opening' }),
  'goLive.upload': (c) =>
    c.goLive.upload({ specKey: 'leave.opening', fileName: 'x.xlsx', contentBase64: 'AAAA' }),
  'goLive.submit': (c) => c.goLive.submit({ batchId: ID }),
  'goLive.discard': (c) => c.goLive.discard({ batchId: ID }),
  'goLive.rows': (c) => c.goLive.rows({ batchId: ID, reason: 'Checking the file' }),
  'goLive.decideException': (c) =>
    c.goLive.decideException({ batchId: ID, row: 2, accept: true, reason: 'Checking the file' }),
  'goLive.declareNone': (c) => c.goLive.declareNone(),
};

/** Who may call what; everyone else is FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  director: [],
  hrexec: [],
  // The second person on a pay file: sees the checklist and decides on what they open, never uploads.
  payroll: [
    'goLive.checklist',
    'goLive.reconciliation',
    'goLive.batches',
    'goLive.batch',
    'goLive.rows',
    'goLive.decideException',
  ],
  hradmin: Object.keys(calls),
  // The administrator does not hold the pay reveal permission, so cannot decide on pay.
  admin: Object.keys(calls).filter((path) => path !== 'goLive.decideException'),
};

describe.skipIf(!gate.available)('go-live router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedGoLiveForTest(t);
  }, 600_000);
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
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('goLive.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    for (const path of paths())
      expect(await code(calls[path]!(signedOut())), path).toBe('UNAUTHORIZED');
  });

  it('refuses a candidate everywhere', async () => {
    for (const path of paths())
      expect(await code(calls[path]!(as('candidate'))), path).toBe('FORBIDDEN');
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

  it('answers an id that is not a record with "not found", never "forbidden"', async () => {
    expect(await code(as('hradmin').goLive.batch({ batchId: ID }))).toBe('NOT_FOUND');
  });

  it('refuses the plain kit commit of pay and balances: they need a second person’s approval', async () => {
    for (const specKey of ['leave.opening', 'compensation.pay_history']) {
      expect(
        await code(
          as('admin').imports.commit({ specKey, fileName: 'x.xlsx', contentBase64: 'AAAA' }),
        ),
        specKey,
      ).toBe('FORBIDDEN');
    }
  });
});
