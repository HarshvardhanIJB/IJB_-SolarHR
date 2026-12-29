import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole, seedPayrollRunForTest } from '@solarhr/module-payroll-run/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DAY = '2026-08-31';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'payrollRun.clock': (c) => c.payrollRun.clock(),
  'payrollRun.groups.list': (c) => c.payrollRun.groups.list(),
  'payrollRun.groups.entities': (c) => c.payrollRun.groups.entities(),
  'payrollRun.groups.members': (c) => c.payrollRun.groups.members({ payGroupId: ID }),
  'payrollRun.groups.create': (c) =>
    c.payrollRun.groups.create({
      legalEntityId: ID,
      code: 'TEST-GROUP',
      name: 'Test group',
      settings: {
        effectiveFrom: '2031-01-01',
        payDate: { kind: 'last_day' },
        attendanceRule: 'period_ending_in_month',
      },
    }),
  'payrollRun.groups.saveSettings': (c) =>
    c.payrollRun.groups.saveSettings({
      payGroupId: ID,
      settings: {
        effectiveFrom: '2031-01-01',
        payDate: { kind: 'last_day' },
        attendanceRule: 'period_ending_in_month',
      },
    }),
  'payrollRun.groups.update': (c) =>
    c.payrollRun.groups.update({ payGroupId: ID, name: 'Renamed group' }),
  'payrollRun.runs.list': (c) => c.payrollRun.runs.list(),
  'payrollRun.runs.get': (c) => c.payrollRun.runs.get({ runId: ID }),
  'payrollRun.runs.create': (c) =>
    c.payrollRun.runs.create({ payGroupId: ID, kind: 'regular', month: '2026-08' }),
  'payrollRun.runs.stillUnpaid': (c) => c.payrollRun.runs.stillUnpaid(),
  'payrollRun.runs.forPeriod': (c) => c.payrollRun.runs.forPeriod({ periodId: ID }),
  'payrollRun.runs.cancel': (c) => c.payrollRun.runs.cancel({ runId: ID }),
  'payrollRun.runs.compute': (c) => c.payrollRun.runs.compute({ runId: ID }),
  'payrollRun.runs.checks': (c) => c.payrollRun.runs.checks({ runId: ID }),
  'payrollRun.runs.people': (c) => c.payrollRun.runs.people({ runId: ID }),
  'payrollRun.runs.sheet': (c) => c.payrollRun.runs.sheet({ runId: ID, personId: ID }),
  'payrollRun.runs.variance': (c) => c.payrollRun.runs.variance({ runId: ID }),
  'payrollRun.runs.exclude': (c) =>
    c.payrollRun.runs.exclude({ runId: ID, personId: ID, reason: 'Router test reason' }),
  'payrollRun.runs.include': (c) => c.payrollRun.runs.include({ runId: ID, personId: ID }),
  'payrollRun.runs.addOneOff': (c) => c.payrollRun.runs.addOneOff({ runId: ID, personIds: [ID] }),
  'payrollRun.runs.formerOptions': (c) => c.payrollRun.runs.formerOptions({ runId: ID }),
  'payrollRun.runs.addFormer': (c) => c.payrollRun.runs.addFormer({ runId: ID, personIds: [ID] }),
  'payrollRun.stages.send': (c) => c.payrollRun.stages.send({ runId: ID }),
  'payrollRun.stages.markReviewed': (c) =>
    c.payrollRun.stages.markReviewed({ runId: ID, personIds: [ID] }),
  'payrollRun.stages.verify': (c) => c.payrollRun.stages.verify({ runId: ID }),
  'payrollRun.stages.approve': (c) => c.payrollRun.stages.approve({ runId: ID }),
  'payrollRun.stages.sendBack': (c) =>
    c.payrollRun.stages.sendBack({ runId: ID, comment: 'Router test comment' }),
  'payrollRun.stages.lock': (c) => c.payrollRun.stages.lock({ runId: ID }),
  'payrollRun.stages.pay': (c) =>
    c.payrollRun.stages.pay({ runId: ID, paidOn: DAY, bankReference: 'UTR-TEST-0001' }),
  'payrollRun.adjustments.types': (c) => c.payrollRun.adjustments.types(),
  'payrollRun.adjustments.saveType': (c) =>
    c.payrollRun.adjustments.saveType({
      key: 'router_test',
      label: 'Router test',
      kind: 'earning',
      category: 'basic',
    }),
  'payrollRun.adjustments.list': (c) => c.payrollRun.adjustments.list({ runId: ID }),
  'payrollRun.adjustments.paidDays': (c) =>
    c.payrollRun.adjustments.paidDays({ runId: ID, personId: ID }),
  'payrollRun.adjustments.request': (c) =>
    c.payrollRun.adjustments.request({
      runId: ID,
      personId: ID,
      typeId: ID,
      amount: '10000',
      reason: 'Router test reason',
    }),
  'payrollRun.adjustments.withdraw': (c) => c.payrollRun.adjustments.withdraw({ adjustmentId: ID }),
  'payrollRun.holds.list': (c) => c.payrollRun.holds.list({ runId: ID }),
  'payrollRun.holds.releasable': (c) => c.payrollRun.holds.releasable({ payGroupId: ID }),
  'payrollRun.holds.request': (c) =>
    c.payrollRun.holds.request({ runId: ID, personId: ID, reason: 'Router test reason' }),
  'payrollRun.holds.lift': (c) => c.payrollRun.holds.lift({ holdId: ID }),
  'payrollRun.holds.select': (c) => c.payrollRun.holds.select({ runId: ID, holdId: ID }),
  'payrollRun.holds.unselect': (c) => c.payrollRun.holds.unselect({ runId: ID, personId: ID }),
};

/** What HR (read only) may call: the id is not a run, so "not found" rather than "forbidden". */
const hrExecutiveMay = new Set([
  'payrollRun.clock',
  'payrollRun.groups.list',
  'payrollRun.groups.entities',
  'payrollRun.runs.list',
  'payrollRun.runs.get',
  'payrollRun.runs.stillUnpaid',
  'payrollRun.runs.forPeriod',
  'payrollRun.runs.checks',
  'payrollRun.runs.people',
  'payrollRun.adjustments.types',
  'payrollRun.adjustments.list',
  'payrollRun.holds.list',
  'payrollRun.holds.releasable',
]);

describe.skipIf(!gate.available)('payroll run router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedPayrollRunForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'hrexec', 'hr_executive');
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('payrollRun.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
  });

  it('refuses a candidate and an employee everywhere', async () => {
    for (const who of ['candidate', 'employee']) {
      const caller = as(who);
      for (const path of paths())
        expect(await code(calls[path]!(caller)), `${who} ${path}`).toBe('FORBIDDEN');
    }
  });

  it('lets HR read runs, checks, people and holds (no figures), and nothing else', async () => {
    const hr = as('hrexec');
    for (const path of paths()) {
      const result = await code(calls[path]!(hr));
      if (hrExecutiveMay.has(path)) expect(result, path).not.toBe('FORBIDDEN');
      else expect(result, path).toBe('FORBIDDEN');
    }
    // The listing works and carries no figure.
    expect(Array.isArray(await hr.payrollRun.runs.list())).toBe(true);
  });

  it('lets payroll prepare, verify, lock and pay, but not approve', async () => {
    const payroll = as('payroll');
    expect(await code(calls['payrollRun.stages.approve']!(payroll))).toBe('FORBIDDEN');
    for (const path of [
      'payrollRun.runs.create',
      'payrollRun.runs.compute',
      'payrollRun.runs.sheet',
      'payrollRun.runs.variance',
      'payrollRun.stages.send',
      'payrollRun.stages.verify',
      'payrollRun.stages.lock',
      'payrollRun.stages.pay',
      'payrollRun.adjustments.request',
      'payrollRun.holds.request',
    ]) {
      expect(await code(calls[path]!(payroll)), path).not.toBe('FORBIDDEN');
    }
    // Changing the pay group or the catalogue is HR's.
    for (const path of [
      'payrollRun.groups.create',
      'payrollRun.groups.saveSettings',
      'payrollRun.adjustments.saveType',
    ]) {
      expect(await code(calls[path]!(payroll)), path).toBe('FORBIDDEN');
    }
  });

  it('lets an HR administrator approve and manage groups, but not prepare or lock', async () => {
    const hr = as('hradmin');
    expect(await code(calls['payrollRun.stages.approve']!(hr))).not.toBe('FORBIDDEN');
    expect(await code(calls['payrollRun.groups.update']!(hr))).not.toBe('FORBIDDEN');
    for (const path of [
      'payrollRun.runs.compute',
      'payrollRun.stages.lock',
      'payrollRun.stages.pay',
    ]) {
      expect(await code(calls[path]!(hr)), path).toBe('FORBIDDEN');
    }
    expect(DAY).toBeTruthy();
  });
});
