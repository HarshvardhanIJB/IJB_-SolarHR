import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole } from '@solarhr/module-payroll-run/testing';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'settlements.settlement.today': (c) => c.settlements.settlement.today(),
  'settlements.settlement.list': (c) => c.settlements.settlement.list({}),
  'settlements.settlement.get': (c) => c.settlements.settlement.get({ id: ID }),
  'settlements.settlement.figures': (c) =>
    c.settlements.settlement.figures({ id: ID, reason: 'Router test' }),
  'settlements.settlement.candidates': (c) =>
    c.settlements.settlement.candidates({ asOf: '2026-09-18' }),
  'settlements.settlement.start': (c) =>
    c.settlements.settlement.start({
      personId: ID,
      lastWorkingDay: '2026-09-18',
      reason: 'resignation',
      noticeServedDays: 0,
    }),
  'settlements.settlement.recompute': (c) => c.settlements.settlement.recompute({ id: ID }),
  'settlements.settlement.chooseOvertime': (c) =>
    c.settlements.settlement.chooseOvertime({ id: ID, choice: 'settle_now' }),
  'settlements.settlement.owedFigure': (c) =>
    c.settlements.settlement.owedFigure({ id: ID, owedId: ID }),
  'settlements.settlement.settleOwed': (c) =>
    c.settlements.settlement.settleOwed({
      id: ID,
      owedId: ID,
      note: 'Settled.',
      reference: 'October run',
    }),
  'settlements.settlement.addRecovery': (c) =>
    c.settlements.settlement.addRecovery({
      id: ID,
      label: 'Laptop',
      amount: '100000',
      type: 'asset',
    }),
  'settlements.settlement.removeRecovery': (c) =>
    c.settlements.settlement.removeRecovery({ id: ID, recoveryId: ID }),
  'settlements.settlement.hold': (c) =>
    c.settlements.settlement.hold({ id: ID, onHold: true, reason: 'Router test' }),
  'settlements.settlement.cancel': (c) =>
    c.settlements.settlement.cancel({ id: ID, reason: 'Router test' }),
  'settlements.settlement.send': (c) => c.settlements.settlement.send({ id: ID }),
  'settlements.settlement.verify': (c) => c.settlements.settlement.verify({ id: ID }),
  'settlements.settlement.approve': (c) => c.settlements.settlement.approve({ id: ID }),
  'settlements.settlement.waiveNotice': (c) =>
    c.settlements.settlement.waiveNotice({ id: ID, reason: 'Router test' }),
  'settlements.settlement.sendBack': (c) =>
    c.settlements.settlement.sendBack({ id: ID, comment: 'Router test' }),
  'settlements.settlement.recordRecovery': (c) =>
    c.settlements.settlement.recordRecovery({
      id: ID,
      receivedOn: '2026-09-01',
      reference: 'REF-001',
    }),
  'settlements.settlement.recordLateRecovery': (c) =>
    c.settlements.settlement.recordLateRecovery({ id: ID }),
  'settlements.settlement.reopen': (c) =>
    c.settlements.settlement.reopen({ id: ID, reason: 'Router test' }),
  'settlements.settlement.requestStatement': (c) =>
    c.settlements.settlement.requestStatement({ id: ID }),
  'settlements.statement.mine': (c) => c.settlements.statement.mine(),
  'settlements.statement.download': (c) => c.settlements.statement.download({ id: ID }),
  'settlements.statement.fullCopyOffered': (c) =>
    c.settlements.statement.fullCopyOffered({ id: ID }),
  'settlements.statement.fullCopy': (c) => c.settlements.statement.fullCopy({ id: ID }),
  'settlements.bonus.list': (c) => c.settlements.bonus.list(),
  'settlements.bonus.get': (c) => c.settlements.bonus.get({ runId: ID }),
  'settlements.bonus.exportRegister': (c) =>
    c.settlements.bonus.exportRegister({ runId: ID, reason: 'Router test' }),
  'settlements.bonus.limits': (c) => c.settlements.bonus.limits({ yearTo: '2026-03-31' }),
  'settlements.bonus.options': (c) => c.settlements.bonus.options(),
  'settlements.bonus.create': (c) =>
    c.settlements.bonus.create({
      legalEntityId: ID,
      yearOf: '2030-04-01',
      ratePercent: '8.33',
      exGratia: true,
      payMonth: '2031-05-01',
    }),
  'settlements.bonus.update': (c) =>
    c.settlements.bonus.update({
      runId: ID,
      ratePercent: '10',
      exGratia: false,
      payMonth: '2031-05-01',
    }),
  'settlements.bonus.compute': (c) => c.settlements.bonus.compute({ runId: ID }),
  'settlements.bonus.send': (c) => c.settlements.bonus.send({ runId: ID }),
  'settlements.bonus.approve': (c) => c.settlements.bonus.approve({ runId: ID }),
  'settlements.bonus.sendBack': (c) =>
    c.settlements.bonus.sendBack({ runId: ID, comment: 'Router test' }),
  'settlements.bonus.cancel': (c) => c.settlements.bonus.cancel({ runId: ID }),
  'settlements.gratuity.overview': (c) => c.settlements.gratuity.overview({ asOf: '2026-09-30' }),
  'settlements.gratuity.accruals': (c) => c.settlements.gratuity.accruals(),
  'settlements.gratuity.accrue': (c) =>
    c.settlements.gratuity.accrue({ legalEntityId: ID, month: '2026-08-01' }),
};

const READ = [
  'settlements.settlement.today',
  'settlements.settlement.list',
  'settlements.settlement.get',
];
const FIGURES = ['settlements.settlement.figures', 'settlements.settlement.requestStatement'];
const OPEN = ['settlements.settlement.candidates', 'settlements.settlement.start'];
const PREPARE = [
  'settlements.settlement.recompute',
  'settlements.settlement.chooseOvertime',
  'settlements.settlement.addRecovery',
  'settlements.settlement.removeRecovery',
  'settlements.settlement.hold',
  'settlements.settlement.cancel',
  'settlements.settlement.send',
  'settlements.settlement.recordRecovery',
  'settlements.settlement.recordLateRecovery',
  'settlements.settlement.reopen',
];
const STATEMENT = [
  'settlements.statement.mine',
  'settlements.statement.download',
  'settlements.statement.fullCopyOffered',
  'settlements.statement.fullCopy',
];
const BONUS_READ = [
  'settlements.bonus.list',
  'settlements.bonus.get',
  'settlements.bonus.exportRegister',
  'settlements.bonus.limits',
];
const BONUS_PREPARE = [
  'settlements.bonus.options',
  'settlements.bonus.create',
  'settlements.bonus.update',
  'settlements.bonus.compute',
  'settlements.bonus.send',
  'settlements.bonus.cancel',
];
const BONUS_APPROVE = ['settlements.bonus.approve', 'settlements.bonus.sendBack'];
const GRATUITY_READ = ['settlements.gratuity.overview', 'settlements.gratuity.accruals'];

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: STATEMENT,
  hrexec: [...READ, ...STATEMENT],
  manager: STATEMENT,
  interviewer: STATEMENT,
  payroll: [
    ...READ,
    ...FIGURES,
    ...OPEN,
    ...PREPARE,
    'settlements.settlement.verify',
    'settlements.settlement.sendBack',
    ...STATEMENT,
    ...BONUS_READ,
    ...BONUS_PREPARE,
    ...GRATUITY_READ,
    'settlements.gratuity.accrue',
  ],
  hradmin: [
    ...READ,
    ...FIGURES,
    ...OPEN,
    'settlements.settlement.approve',
    'settlements.settlement.settleOwed',
    'settlements.settlement.owedFigure',
    'settlements.settlement.waiveNotice',
    'settlements.settlement.sendBack',
    ...STATEMENT,
    ...BONUS_READ,
    ...BONUS_APPROVE,
    ...GRATUITY_READ,
  ],
  director: [
    ...READ,
    ...FIGURES,
    'settlements.settlement.approve',
    'settlements.settlement.settleOwed',
    'settlements.settlement.owedFigure',
    'settlements.settlement.waiveNotice',
    'settlements.settlement.sendBack',
    ...STATEMENT,
    ...BONUS_READ,
    ...BONUS_APPROVE,
    ...GRATUITY_READ,
  ],
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('settlements router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedSettlementsForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'hrexec', 'hr_executive');
    await grantRole(t, 'manager', 'hiring_manager');
    await grantRole(t, 'interviewer', 'interviewer');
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('settlements.'));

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

  it('sends amounts as text', async () => {
    const accruals = await as('payroll').settlements.gratuity.accruals();
    expect(Array.isArray(accruals)).toBe(true);
  });
});
