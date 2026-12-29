import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole, seedPeriodCloseForTest } from '@solarhr/module-period-close/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DAY = '2026-10-14';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'periodClose.clock': (c) => c.periodClose.clock(),
  'periodClose.periods.recent': (c) => c.periodClose.periods.recent(),
  'periodClose.periods.entities': (c) => c.periodClose.periods.entities(),
  'periodClose.periods.start': (c) => c.periodClose.periods.start({ periodId: ID }),
  'periodClose.team.get': (c) => c.periodClose.team.get({ periodId: ID }),
  'periodClose.team.days': (c) => c.periodClose.team.days({ periodId: ID, personId: ID }),
  'periodClose.team.signOff': (c) => c.periodClose.team.signOff({ periodId: ID }),
  'periodClose.team.sendBack': (c) =>
    c.periodClose.team.sendBack({ periodId: ID, personId: ID, note: 'Please check the 14th.' }),
  'periodClose.line.get': (c) => c.periodClose.line.get({ periodId: ID }),
  'periodClose.checks.get': (c) => c.periodClose.checks.get({ periodId: ID }),
  'periodClose.checks.convertAbsences': (c) =>
    c.periodClose.checks.convertAbsences({ periodId: ID, reason: 'Router test' }),
  'periodClose.close.prepare': (c) => c.periodClose.close.prepare({ periodId: ID }),
  'periodClose.close.reopen': (c) =>
    c.periodClose.close.reopen({ periodId: ID, reason: 'Router test reason' }),
  'periodClose.close.requests': (c) => c.periodClose.close.requests({ periodId: ID }),
  'periodClose.register.get': (c) => c.periodClose.register.get({ periodId: ID }),
  'periodClose.register.preview': (c) => c.periodClose.register.preview({ periodId: ID }),
  'periodClose.register.versions': (c) => c.periodClose.register.versions({ periodId: ID }),
  'periodClose.settings.list': (c) => c.periodClose.settings.list(),
  'periodClose.settings.save': (c) =>
    c.periodClose.settings.save({
      legalEntityId: ID,
      effectiveFrom: '2031-01-01',
      startDay: 26,
      cutOffDays: 5,
      reminderDays: [3, 1],
    }),
  'periodClose.overtime.list': (c) => c.periodClose.overtime.list(),
  'periodClose.overtime.status': (c) => c.periodClose.overtime.status({ periodId: ID }),
  'periodClose.overtime.compute': (c) => c.periodClose.overtime.compute({ periodId: ID }),
  'periodClose.overtime.uncounted': (c) => c.periodClose.overtime.uncounted({ periodId: ID }),
  'periodClose.overtime.register': (c) => c.periodClose.overtime.register({ periodId: ID }),
  'periodClose.overtime.verifyRegister': (c) =>
    c.periodClose.overtime.verifyRegister({ periodId: ID, hash: '0'.repeat(64) }),
  'periodClose.adjustments.list': (c) => c.periodClose.adjustments.list(),
  'periodClose.adjustments.request': (c) =>
    c.periodClose.adjustments.request({
      personId: ID,
      workDate: DAY,
      milliDays: 1000,
      reason: 'Router test reason',
    }),
  'periodClose.closed.days': (c) =>
    c.periodClose.closed.days({ personIds: [ID], from: DAY, to: DAY }),
};

/** Procedures an employee (own overtime only) may call; every other one must be refused. */
const employeeMay = new Set([
  'periodClose.clock',
  // The period dates are organisation data the overtime screen needs for its picker.
  'periodClose.periods.recent',
  'periodClose.overtime.list',
  'periodClose.overtime.status',
  // Their own lines only.
  'periodClose.overtime.register',
  'periodClose.closed.days',
]);

/** What a manager (team scope) may add: verify and confirm their team, see the periods, overtime of the team. */
const managerMay = new Set([
  ...employeeMay,
  'periodClose.team.get',
  'periodClose.team.days',
  'periodClose.team.signOff',
  'periodClose.team.sendBack',
  'periodClose.overtime.compute',
  'periodClose.overtime.uncounted',
]);

describe.skipIf(!gate.available)('period close router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedPeriodCloseForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'manager', 'hiring_manager');
    await grantRole(t, 'payroll', 'payroll');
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('periodClose.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
    }
  });

  it('refuses a candidate everywhere', async () => {
    const candidate = as('candidate');
    for (const path of paths()) {
      expect(await code(calls[path]!(candidate)), path).toBe('FORBIDDEN');
    }
  });

  it('refuses an employee on every procedure outside their own overtime', async () => {
    const employee = as('employee');
    for (const path of paths().filter((p) => !employeeMay.has(p))) {
      expect(await code(calls[path]!(employee)), path).toBe('FORBIDDEN');
    }
  });

  it('refuses a manager on everything beyond their own line: the whole line, checks, close, register, settings, adjustments', async () => {
    const manager = as('manager');
    for (const path of paths().filter((p) => !managerMay.has(p))) {
      expect(await code(calls[path]!(manager)), path).toBe('FORBIDDEN');
    }
  });

  it('refuses payroll everything that changes a period, and lets it read the register', async () => {
    const payroll = as('payroll');
    for (const path of [
      'periodClose.periods.start',
      'periodClose.team.get',
      'periodClose.team.signOff',
      'periodClose.checks.convertAbsences',
      'periodClose.close.prepare',
      'periodClose.close.reopen',
      'periodClose.settings.save',
      'periodClose.overtime.compute',
      'periodClose.overtime.uncounted',
      'periodClose.adjustments.request',
    ]) {
      expect(await code(calls[path]!(payroll)), path).toBe('FORBIDDEN');
    }
    // Readable (the id is not a period, so "not found" rather than "forbidden").
    for (const path of ['periodClose.register.get', 'periodClose.register.versions']) {
      expect(await code(calls[path]!(payroll)), path).not.toBe('FORBIDDEN');
    }
  });

  it('lets HR read periods, settings and the pre-close checks', async () => {
    const hr = as('hradmin');
    expect(Array.isArray(await hr.periodClose.settings.list())).toBe(true);
    expect(Array.isArray(await hr.periodClose.periods.entities())).toBe(true);
    expect(await code(calls['periodClose.checks.get']!(hr))).toBe('NOT_FOUND');
    expect((await hr.periodClose.periods.recent()).periods.length).toBeGreaterThan(0);
    // An employee has no person-scoped route into another person's days.
    expect(await code(as('employee').periodClose.team.days({ periodId: ID, personId: ID }))).toBe(
      'FORBIDDEN',
    );
  });
});
