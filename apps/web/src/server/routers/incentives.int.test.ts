import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole, seedIncentivesForTest } from '@solarhr/module-incentives/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const SPEC = {
  measureKey: 'sales',
  eligibleDepartments: '',
  eligibleGrades: '',
  eligibleDesignations: '',
  eligiblePeople: '',
  noticeEligible: false,
  rounding: 'nearest' as const,
  capPerCycle: '0',
  capPerYear: '0',
  capYear: 'fy' as const,
  cycle: 'biweekly' as const,
  cycleAnchor: '2031-01-06',
  payComponent: 'incentive',
  personPart: 'by_day' as const,
  cutoffDay: 1,
  shortCycle: 'prorate' as const,
  baseAmount: '1000',
  targetValue: '10',
  thresholds: [{ upTo: null, payout: '100' }],
};

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'incentives.schemes.list': (c) => c.incentives.schemes.list(),
  'incentives.schemes.get': (c) => c.incentives.schemes.get({ schemeId: ID }),
  'incentives.schemes.create': (c) =>
    c.incentives.schemes.create({
      code: 'routertest',
      name: 'Router test scheme',
      kind: 'target',
      effectiveFrom: '2031-01-01',
      spec: SPEC,
    }),
  'incentives.schemes.propose': (c) =>
    c.incentives.schemes.propose({
      schemeId: ID,
      effectiveFrom: '2031-02-01',
      changeNote: 'Router test change',
      spec: SPEC,
    }),
  'incentives.inputs.list': (c) => c.incentives.inputs.list(),
  'incentives.inputs.people': (c) => c.incentives.inputs.people(),
  'incentives.inputs.enter': (c) =>
    c.incentives.inputs.enter({
      schemeId: ID,
      measure: 'value',
      personId: ID,
      ref: '',
      periodFrom: '2031-01-01',
      periodTo: '2031-01-14',
      value: '1',
      shares: [],
      evidence: 'Router test',
    }),
  'incentives.inputs.void': (c) => c.incentives.inputs.void({ inputId: ID, reason: 'Router test' }),
  'incentives.cycles.list': (c) => c.incentives.cycles.list(),
  'incentives.cycles.get': (c) => c.incentives.cycles.get({ cycleId: ID }),
  'incentives.cycles.line': (c) => c.incentives.cycles.line({ cycleId: ID, personId: ID }),
  'incentives.cycles.create': (c) => c.incentives.cycles.create({ schemeId: ID }),
  'incentives.cycles.compute': (c) => c.incentives.cycles.compute({ cycleId: ID }),
  'incentives.cycles.send': (c) => c.incentives.cycles.send({ cycleId: ID }),
  'incentives.cycles.verify': (c) => c.incentives.cycles.verify({ cycleId: ID }),
  'incentives.cycles.approve': (c) => c.incentives.cycles.approve({ cycleId: ID }),
  'incentives.cycles.close': (c) =>
    c.incentives.cycles.close({ cycleId: ID, reason: 'Router test' }),
  'incentives.cycles.cancel': (c) =>
    c.incentives.cycles.cancel({ cycleId: ID, reason: 'Router test' }),
  'incentives.cycles.requestRelease': (c) =>
    c.incentives.cycles.requestRelease({ lineId: ID, reason: 'Router test' }),
  'incentives.cycles.approveRelease': (c) => c.incentives.cycles.approveRelease({ lineId: ID }),
  'incentives.cycles.sendBack': (c) =>
    c.incentives.cycles.sendBack({ cycleId: ID, comment: 'Router test' }),
  'incentives.mine.list': (c) => c.incentives.mine.list(),
  'incentives.mine.get': (c) => c.incentives.mine.get({ cycleId: ID }),
  'incentives.mine.link': (c) => c.incentives.mine.link({ cycleId: ID }),
  'incentives.team.list': (c) => c.incentives.team.list(),
};

// Everyone who works may read their own statements.
const own = ['incentives.mine.list', 'incentives.mine.get', 'incentives.mine.link'];
const readSchemes = ['incentives.schemes.list', 'incentives.schemes.get'];
const readCycles = [
  'incentives.cycles.list',
  'incentives.cycles.get',
  'incentives.cycles.line',
  'incentives.cycles.sendBack',
];
const inputs = [
  'incentives.inputs.list',
  'incentives.inputs.people',
  'incentives.inputs.enter',
  'incentives.inputs.void',
];
const prepare = [
  'incentives.cycles.create',
  'incentives.cycles.compute',
  'incentives.cycles.send',
  'incentives.cycles.cancel',
  'incentives.cycles.requestRelease',
];
const approve = [
  'incentives.cycles.approve',
  'incentives.cycles.close',
  'incentives.cycles.approveRelease',
];

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: ['incentives.team.list'],
  director: [...readSchemes, ...readCycles, ...approve, 'incentives.team.list'],
  hrexec: [...readSchemes, ...readCycles, ...inputs, ...prepare],
  hradmin: [
    ...readSchemes,
    'incentives.schemes.create',
    'incentives.schemes.propose',
    ...readCycles,
    ...inputs,
    ...prepare,
    ...approve,
  ],
  payroll: [...readSchemes, ...readCycles, 'incentives.cycles.verify', 'incentives.inputs.list'],
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('incentives router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedIncentivesForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'hrexec', 'hr_executive');
    await grantRole(t, 'payroll', 'payroll');
    await grantRole(t, 'hradmin', 'hr_admin');
    await grantRole(t, 'director', 'director');
  }, 300_000);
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('incentives.'));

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
        const allowed = own.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }

  it('answers an id that is not a record with "not found", never "forbidden"', async () => {
    expect(await code(as('hradmin').incentives.schemes.get({ schemeId: ID }))).toBe('NOT_FOUND');
    expect(await code(as('hradmin').incentives.cycles.get({ cycleId: ID }))).toBe('NOT_FOUND');
    expect(await code(as('payroll').incentives.cycles.verify({ cycleId: ID }))).toBe('NOT_FOUND');
    expect(await code(as('hradmin').incentives.cycles.approve({ cycleId: ID }))).toBe('NOT_FOUND');
  });

  it('keeps a value as text and refuses a float amount sent as a number', async () => {
    const caller = as('hradmin');
    expect(
      await code(
        caller.incentives.inputs.enter({
          schemeId: ID,
          measure: 'value',
          personId: ID,
          ref: '',
          periodFrom: '2031-01-01',
          periodTo: '2031-01-14',
          value: 12.5 as unknown as string,
          shares: [],
          evidence: 'Router test',
        }),
      ),
    ).toBe('BAD_REQUEST');
  });
});
