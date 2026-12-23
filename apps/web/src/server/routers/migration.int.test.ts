import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedMigrationForTest } from '@solarhr/module-migration/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'migration.checklist': (c) => c.migration.checklist(),
  'migration.reconciliation': (c) => c.migration.reconciliation(),
  'migration.batches': (c) => c.migration.batches(),
  'migration.batch': (c) => c.migration.batch({ batchId: ID }),
  'migration.template': (c) => c.migration.template({ specKey: 'leave.opening' }),
  'migration.upload': (c) =>
    c.migration.upload({ specKey: 'leave.opening', fileName: 'x.xlsx', contentBase64: 'AAAA' }),
  'migration.submit': (c) => c.migration.submit({ batchId: ID }),
  'migration.discard': (c) => c.migration.discard({ batchId: ID }),
};

/** Who may call what; everyone else is FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  director: [],
  hrexec: [],
  payroll: [],
  hradmin: Object.keys(calls),
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('migration router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedMigrationForTest(t);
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
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('migration.'));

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
    expect(await code(as('hradmin').migration.batch({ batchId: ID }))).toBe('NOT_FOUND');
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
