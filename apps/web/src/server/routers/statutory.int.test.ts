import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole } from '@solarhr/module-payroll-run/testing';
import { seedStatutoryForTest } from '@solarhr/module-statutory/testing';
import { DEMO_PF_ECR } from '@solarhr/module-statutory';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'statutory.calendar.get': (c) => c.statutory.calendar.get({}),
  'statutory.calendar.entities': (c) => c.statutory.calendar.entities(),
  'statutory.calendar.today': (c) => c.statutory.calendar.today(),
  'statutory.obligation.open': (c) =>
    c.statutory.obligation.open({
      legalEntityId: ID,
      kind: 'pf',
      stateCode: null,
      periodFrom: '2026-08-01',
    }),
  'statutory.filing.get': (c) => c.statutory.filing.get({ obligationId: ID }),
  'statutory.filing.preview': (c) => c.statutory.filing.preview({ obligationId: ID }),
  'statutory.filing.prepare': (c) => c.statutory.filing.prepare({ obligationId: ID }),
  'statutory.filing.generate': (c) => c.statutory.filing.generate({ obligationId: ID }),
  'statutory.filing.download': (c) => c.statutory.filing.download({ fileId: ID }),
  'statutory.challan.list': (c) => c.statutory.challan.list({ obligationId: ID }),
  'statutory.challan.locate': (c) => c.statutory.challan.locate({ challanId: ID }),
  'statutory.challan.record': (c) =>
    c.statutory.challan.record({
      obligationId: ID,
      kind: 'filed',
      eventDate: '2026-09-01',
      referenceNo: 'ACK-0001',
    }),
  'statutory.challan.withdraw': (c) => c.statutory.challan.withdraw({ challanId: ID }),
  'statutory.challan.confirm': (c) => c.statutory.challan.confirm({ challanId: ID }),
  'statutory.challan.reject': (c) =>
    c.statutory.challan.reject({ challanId: ID, comment: 'Router test' }),
  'statutory.proof.request': (c) =>
    c.statutory.proof.request({
      obligationId: ID,
      fileName: 'challan.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 1000,
    }),
  'statutory.proof.complete': (c) => c.statutory.proof.complete({ intentId: ID }),
  'statutory.registers.templates': (c) => c.statutory.registers.templates(),
  'statutory.registers.list': (c) => c.statutory.registers.list({ legalEntityId: ID }),
  'statutory.registers.request': (c) =>
    c.statutory.registers.request({
      legalEntityId: ID,
      month: '2026-08-01',
      kind: 'wage',
      format: 'xlsx',
    }),
  'statutory.registers.download': (c) => c.statutory.registers.download({ fileId: ID }),
  'statutory.settings.get': (c) => c.statutory.settings.get(),
  'statutory.settings.save': (c) =>
    c.statutory.settings.save({ leadDays: [7, 3, 1], dueSoonDays: 7, fallbackRoleKey: 'hr_admin' }),
  'statutory.settings.setEntityOwner': (c) =>
    c.statutory.settings.setEntityOwner({ legalEntityId: ID, kind: null, owner: null }),
  'statutory.settings.setObligationOwner': (c) =>
    c.statutory.settings.setObligationOwner({ obligationId: ID, owner: null }),
  'statutory.settings.layouts': (c) => c.statutory.settings.layouts(),
  'statutory.settings.saveLayout': (c) =>
    c.statutory.settings.saveLayout({
      key: 'router_test',
      name: 'Router test layout',
      stateCode: null,
      effectiveFrom: '2031-01-01',
      definition: DEMO_PF_ECR,
    }),
  'statutory.settings.saveRegisterTemplate': (c) =>
    c.statutory.settings.saveRegisterTemplate({
      key: 'router_test',
      name: 'Router test register',
      stateCode: null,
      effectiveFrom: '2031-01-01',
      definition: {},
    }),
};

const READ = [
  'statutory.calendar.get',
  'statutory.calendar.entities',
  'statutory.calendar.today',
  'statutory.settings.get',
];
const FILING_READ = [
  'statutory.obligation.open',
  'statutory.filing.get',
  'statutory.challan.list',
  'statutory.challan.locate',
  'statutory.settings.layouts',
];
const REGISTERS = [
  'statutory.registers.templates',
  'statutory.registers.list',
  'statutory.registers.request',
  'statutory.registers.download',
];

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  hrexec: [],
  manager: [],
  interviewer: [],
  payroll: [
    ...READ,
    ...FILING_READ,
    'statutory.filing.preview',
    'statutory.filing.prepare',
    'statutory.filing.generate',
    'statutory.filing.download',
    'statutory.challan.record',
    'statutory.challan.withdraw',
    'statutory.proof.request',
    'statutory.proof.complete',
    ...REGISTERS,
  ],
  hradmin: [
    ...READ,
    ...FILING_READ,
    'statutory.challan.confirm',
    'statutory.challan.reject',
    ...REGISTERS,
    'statutory.settings.save',
    'statutory.settings.setEntityOwner',
    'statutory.settings.setObligationOwner',
    'statutory.settings.saveLayout',
    'statutory.settings.saveRegisterTemplate',
  ],
  director: READ,
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('statutory router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedStatutoryForTest(t);
    await grantRole(t, 'employee', 'employee');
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('statutory.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
  });

  it('refuses a candidate everywhere', async () => {
    const caller = as('candidate');
    for (const path of paths()) expect(await code(calls[path]!(caller)), path).toBe('FORBIDDEN');
  });

  for (const who of Object.keys(MAY)) {
    it(`lets ${who} call what the role allows and nothing else`, async () => {
      const caller = as(who);
      const wrong: string[] = [];
      for (const path of paths()) {
        const result = await code(calls[path]!(caller));
        const allowed = MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }

  it('shows the calendar of the seeded entities to the director', async () => {
    const entities = await as('director').statutory.calendar.entities();
    expect(entities.length).toBeGreaterThan(0);
    const calendar = await as('director').statutory.calendar.get({
      legalEntityId: entities[0]!.id,
    });
    expect(calendar.rows.length).toBeGreaterThan(0);
    expect(calendar.rows.every((r) => r.legalEntityId === entities[0]!.id)).toBe(true);
  });
});
