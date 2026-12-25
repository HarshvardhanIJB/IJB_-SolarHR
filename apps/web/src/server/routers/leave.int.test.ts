import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { and, eq, isNull } from '@solarhr/db/orm';
import { orgs, people, roleAssignments } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { addEmployeeLogin, grantRole, seedLeaveForTest } from '@solarhr/module-leave/testing';
import { runAccrual } from '@solarhr/module-leave';
import { withScope } from '@solarhr/core';
import { listPayrollInputSources } from '@solarhr/module-payroll-run';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DAY = '2026-11-16';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'leave.clock': (c) => c.leave.clock(),
  'leave.me.balances': (c) => c.leave.me.balances(),
  'leave.me.ledger': (c) => c.leave.me.ledger({ leaveTypeId: ID }),
  'leave.me.holidays': (c) => c.leave.me.holidays({ year: 2026 }),
  'leave.me.preview': (c) =>
    c.leave.me.preview({
      leaveTypeId: ID,
      fromDate: DAY,
      toDate: DAY,
      startPortion: 'full',
      endPortion: 'full',
    }),
  'leave.me.submit': (c) =>
    c.leave.me.submit({
      leaveTypeId: ID,
      fromDate: DAY,
      toDate: DAY,
      startPortion: 'full',
      endPortion: 'full',
      reason: 'Router test',
    }),
  'leave.me.cancel': (c) => c.leave.me.cancel({ requestId: ID }),
  'leave.me.extend': (c) =>
    c.leave.me.extend({ requestId: ID, toDate: DAY, reason: 'Router test' }),
  'leave.me.earlyEnd': (c) =>
    c.leave.me.earlyEnd({ requestId: ID, cancelFrom: DAY, reason: 'Router test' }),
  'leave.requests.list': (c) => c.leave.requests.list(),
  'leave.requests.withdrawSentBack': (c) => c.leave.requests.withdrawSentBack({ requestId: ID }),
  'leave.team.calendar': (c) => c.leave.team.calendar({ from: DAY, to: '2026-11-30' }),
  'leave.team.whoIsOut': (c) => c.leave.team.whoIsOut({ date: DAY }),
  'leave.types.list': (c) => c.leave.types.list(),
  'leave.types.history': (c) => c.leave.types.history({ id: ID }),
  'leave.types.save': (c) =>
    c.leave.types.save({
      code: 'RTEST',
      name: 'Router test',
      category: 'custom',
      effectiveFrom: DAY,
      paid: true,
      halfDaysAllowed: false,
      documentAfterDays: null,
      accrues: false,
      eligibleGender: null,
      eligibleEmploymentTypes: [],
    }),
  'leave.calendars.list': (c) => c.leave.calendars.list(),
  'leave.calendars.get': (c) => c.leave.calendars.get({ id: ID }),
  'leave.calendars.places': (c) => c.leave.calendars.places(),
  'leave.calendars.create': (c) =>
    c.leave.calendars.create({ year: 2031, name: 'Router test', scopeType: 'all', scopeRef: null }),
  'leave.calendars.startChange': (c) => c.leave.calendars.startChange({ calendarId: ID }),
  'leave.calendars.saveHolidays': (c) =>
    c.leave.calendars.saveHolidays({ versionId: ID, holidays: [] }),
  'leave.calendars.submit': (c) => c.leave.calendars.submit({ versionId: ID }),
  'leave.policy.get': (c) => c.leave.policy.get(),
  'leave.balances.person': (c) => c.leave.balances.person({ personId: ID }),
  'leave.balances.ledger': (c) => c.leave.balances.ledger({ personId: ID, leaveTypeId: ID }),
  'leave.balances.overview': (c) => c.leave.balances.overview(),
  'leave.adjustments.list': (c) => c.leave.adjustments.list(),
  'leave.adjustments.request': (c) =>
    c.leave.adjustments.request({
      personId: ID,
      leaveTypeId: ID,
      milliDays: 1000,
      reason: 'Router test',
    }),
  'leave.lop.register': (c) => c.leave.lop.register({ from: '2026-11-01', to: '2026-11-30' }),
  'leave.lop.convert': (c) =>
    c.leave.lop.convert({ personId: ID, date: DAY, reason: 'Router test' }),
  'leave.lop.reverse': (c) => c.leave.lop.reverse({ entryId: ID, reason: 'Router test' }),
  'leave.export.lossOfPay': (c) =>
    c.leave.export.lossOfPay({ from: '2026-11-01', to: '2026-11-30' }),
  'leave.export.leaveTaken': (c) =>
    c.leave.export.leaveTaken({ from: '2026-11-01', to: '2026-11-30' }),
  'leave.jobs.accrual': (c) => c.leave.jobs.accrual({ from: '2026-11-01', to: '2026-11-30' }),
  'leave.jobs.compOff': (c) => c.leave.jobs.compOff({ from: '2026-11-01', to: '2026-11-30' }),
  'leave.documents.list': (c) => c.leave.documents.list({ requestId: ID }),
  'leave.documents.requestUpload': (c) =>
    c.leave.documents.requestUpload({
      requestId: ID,
      title: 'Certificate',
      fileName: 'a.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 1000,
    }),
  'leave.documents.complete': (c) => c.leave.documents.complete({ requestId: ID, intentId: ID }),
  'leave.documents.download': (c) => c.leave.documents.download({ requestId: ID, documentId: ID }),
};

const rest = {
  leaveTypeId: ID,
  fromDate: DAY,
  toDate: DAY,
  startPortion: 'full' as const,
  endPortion: 'full' as const,
};
Object.assign(calls, {
  'leave.me.encashOptions': (c: Caller) => c.leave.me.encashOptions(),
  'leave.me.encash': (c: Caller) => c.leave.me.encash({ leaveTypeId: ID, milliDays: 1000 }),
  'leave.overrides.options': (c: Caller) => c.leave.overrides.options(),
  'leave.overrides.preview': (c: Caller) => c.leave.overrides.preview({ ...rest, personId: ID }),
  'leave.overrides.submit': (c: Caller) =>
    c.leave.overrides.submit({
      ...rest,
      personId: ID,
      reason: 'Router test',
      overrideReason: 'Router test of the override',
    }),
  'leave.settings.get': (c: Caller) => c.leave.settings.get(),
  'leave.settings.save': (c: Caller) => c.leave.settings.save({ absenceAlertDays: null }),
  'leave.settings.yearStarts': (c: Caller) => c.leave.settings.yearStarts(),
  'leave.settings.proposeYearStart': (c: Caller) =>
    c.leave.settings.proposeYearStart({ startMonth: 4, effectiveFrom: '2031-04-01' }),
  'leave.settings.postings': (c: Caller) => c.leave.settings.postings(),
  'leave.settings.savePosting': (c: Caller) =>
    c.leave.settings.savePosting({
      personId: ID,
      siteLocationId: ID,
      baseLocationId: '00000000-0000-4000-8000-000000000002',
      fromDate: DAY,
      toDate: null,
    }),
  'leave.settings.endPosting': (c: Caller) => c.leave.settings.endPosting({ id: ID, toDate: DAY }),
  'leave.types.changes': (c: Caller) => c.leave.types.changes(),
  'leave.types.payComponents': (c: Caller) => c.leave.types.payComponents(),
  'leave.settings.choices': (c: Caller) => c.leave.settings.choices(),
  'leave.yearEnd.list': (c: Caller) => c.leave.yearEnd.list(),
  'leave.yearEnd.waiting': (c: Caller) => c.leave.yearEnd.waiting(),
  'leave.yearEnd.propose': (c: Caller) => c.leave.yearEnd.propose(),
  'leave.yearEnd.submit': (c: Caller) => c.leave.yearEnd.submit({ runId: ID }),
  'leave.encashments.list': (c: Caller) => c.leave.encashments.list(),
  'leave.absences.list': (c: Caller) => c.leave.absences.list(),
});

/** Procedures an employee (own leave only) may call; every other one must be refused. */
const employeeMay = new Set([
  'leave.clock',
  'leave.me.balances',
  'leave.me.ledger',
  'leave.me.holidays',
  'leave.me.preview',
  'leave.me.submit',
  'leave.me.cancel',
  'leave.me.extend',
  'leave.me.earlyEnd',
  'leave.requests.list',
  'leave.team.calendar',
  'leave.team.whoIsOut',
  'leave.types.list',
  'leave.types.history',
  'leave.calendars.list',
  'leave.calendars.get',
  'leave.balances.person',
  'leave.balances.ledger',
  'leave.balances.overview',
  'leave.documents.list',
  'leave.documents.requestUpload',
  'leave.documents.complete',
  'leave.documents.download',
  'leave.me.encashOptions',
  'leave.me.encash',
  'leave.settings.get',
  'leave.settings.yearStarts',
  'leave.settings.postings',
  'leave.types.changes',
  'leave.encashments.list',
]);

// The web application computes and locks pay runs: loading its router has to register the pay line.
describe('web start-up', () => {
  it('registers the pay line of an encashment', () => {
    expect(appRouter._def.procedures).toBeDefined();
    expect(listPayrollInputSources().map((source) => source.key)).toContain('leave');
  });
});

describe.skipIf(!gate.available)('leave router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedLeaveForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'manager', 'hiring_manager');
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
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('leave.'));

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

  it('refuses an employee on every procedure outside their own leave', async () => {
    const employee = as('employee');
    for (const path of paths().filter((p) => !employeeMay.has(p))) {
      expect(await code(calls[path]!(employee)), path).toBe('FORBIDDEN');
    }
  });

  it('refuses types, calendars, adjustments, loss of pay, exports and jobs to a manager with team scope', async () => {
    const manager = as('manager');
    for (const path of [
      'leave.types.save',
      'leave.calendars.places',
      'leave.calendars.create',
      'leave.calendars.startChange',
      'leave.calendars.saveHolidays',
      'leave.calendars.submit',
      'leave.adjustments.request',
      'leave.lop.convert',
      'leave.lop.reverse',
      'leave.export.lossOfPay',
      'leave.export.leaveTaken',
      'leave.jobs.accrual',
      'leave.jobs.compOff',
      'leave.requests.withdrawSentBack',
      'leave.overrides.options',
      'leave.overrides.preview',
      'leave.overrides.submit',
      'leave.settings.save',
      'leave.settings.proposeYearStart',
      'leave.settings.savePosting',
      'leave.settings.endPosting',
      'leave.types.payComponents',
      'leave.settings.choices',
      'leave.yearEnd.list',
      'leave.yearEnd.waiting',
      'leave.yearEnd.propose',
      'leave.yearEnd.submit',
    ]) {
      expect(await code(calls[path]!(manager)), path).toBe('FORBIDDEN');
    }
  });

  it('offers HR of one department only its people, and no year end of the company', async () => {
    const everyone = await as('hradmin').leave.settings.choices();
    const [unlinked] = await t.client.db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, t.orgId), isNull(people.userId)))
      .limit(1);
    const narrow = await addEmployeeLogin(t, {
      name: 'Department Demo-Admin',
      personId: unlinked!.id,
      roleKey: 'hr_admin',
    });
    await t.client.db
      .update(roleAssignments)
      .set({ scopeType: 'department', scopeRef: randomUUID() })
      .where(eq(roleAssignments.userId, narrow.userId!));
    const caller = createCaller(
      contextFor({
        userId: narrow.userId!,
        orgId: t.orgId,
        userType: 'staff',
        twoFactorEnabled: true,
      }),
    );
    const offered = await caller.leave.settings.choices();
    expect(offered.people.length).toBeLessThan(everyone.people.length);
    expect(await code(caller.leave.yearEnd.propose())).toBe('FORBIDDEN');
  });

  it('lets HR read the screens’ procedures, an employee see their own balances and a manager only their team’s', async () => {
    const hr = as('hradmin');
    expect((await hr.leave.types.list()).length).toBeGreaterThan(5);
    expect((await hr.leave.policy.get()).matrix?.fields.length).toBeGreaterThan(10);
    expect((await hr.leave.calendars.list({ year: 2026 })).length).toBeGreaterThan(0);

    await withScope(t.client.db, await t.actor('hradmin'), (s) =>
      runAccrual(
        s,
        { from: '2026-01-01', to: '2026-03-31' },
        { now: new Date('2026-03-31T10:00:00+05:30') },
      ),
    );
    const employee = as('employee');
    const mine = await employee.leave.me.balances();
    expect(mine.balances.some((b) => b.code === 'EL' && b.balanceMilli > 0)).toBe(true);
    // Another person's balances are "not found" for an employee, and visible to their manager.
    const other = t.id('person:POS-0007');
    expect(await code(employee.leave.balances.person({ personId: other }))).toBe('NOT_FOUND');
    expect(
      (await as('manager').leave.balances.person({ personId: t.id('person:POS-0005') })).length,
    ).toBeGreaterThan(0);
  });
});
