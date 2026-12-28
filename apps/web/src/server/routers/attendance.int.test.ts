import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole, seedAttendanceForTest } from '@solarhr/module-attendance/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DAY = '2026-11-16';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'attendance.clock': (c) => c.attendance.clock(),
  'attendance.me.status': (c) => c.attendance.me.status(),
  'attendance.me.punch': (c) =>
    c.attendance.me.punch({ idempotencyKey: 'router-test-key-1', source: 'web' }),
  'attendance.me.consent': (c) =>
    c.attendance.me.consent({ text: 'I agree to the selfie notice shown to me.' }),
  'attendance.me.month': (c) => c.attendance.me.month({ month: '2026-11' }),
  'attendance.me.acceptNotice': (c) =>
    c.attendance.me.acceptNotice({
      text: 'The notice as it was shown.',
      retentionDays: 90,
      version: 'v1',
    }),
  'attendance.me.checkIn': (c) =>
    c.attendance.me.checkIn({ idempotencyKey: 'router-check-1', place: 'Router test' }),
  'attendance.duty.sentBack': (c) => c.attendance.duty.sentBack(),
  'attendance.duty.closeSentBack': (c) =>
    c.attendance.duty.closeSentBack({ id: ID, reason: 'Router test reason' }),
  'attendance.duty.mine': (c) => c.attendance.duty.mine(),
  'attendance.duty.reports': (c) => c.attendance.duty.reports(),
  'attendance.duty.proposed': (c) => c.attendance.duty.proposed(),
  'attendance.duty.propose': (c) =>
    c.attendance.duty.propose({
      personId: ID,
      workDate: DAY,
      kind: 'off_day',
      plannedMinutes: 60,
      reason: 'Router test proposal',
    }),
  'attendance.duty.answer': (c) => c.attendance.duty.answer({ id: ID, accept: false }),
  'attendance.duty.restDays': (c) => c.attendance.duty.restDays(),
  'attendance.duty.giveRestDay': (c) =>
    c.attendance.duty.giveRestDay({ personId: ID, workedOn: DAY, takenOn: '2026-11-25' }),
  'attendance.duty.cancelRestDay': (c) => c.attendance.duty.cancelRestDay({ id: ID }),
  'attendance.duty.minimum': (c) => c.attendance.duty.minimum({ date: DAY }),
  'attendance.duty.request': (c) =>
    c.attendance.duty.request({
      workDate: DAY,
      kind: 'off_day',
      plannedMinutes: 60,
      reason: 'Router test request',
    }),
  'attendance.duty.unapproved': (c) => c.attendance.duty.unapproved({ from: DAY, to: DAY }),
  'attendance.places.day': (c) => c.attendance.places.day({ personId: ID, date: DAY }),
  'attendance.places.site': (c) => c.attendance.places.site({ siteId: ID, date: DAY }),
  'attendance.places.photo': (c) => c.attendance.places.photo({ checkInId: ID }),
  'attendance.places.sites': (c) => c.attendance.places.sites(),
  'attendance.places.pending': (c) => c.attendance.places.pending(),
  'attendance.places.retention': (c) => c.attendance.places.retention(),
  'attendance.places.saveRetention': (c) =>
    c.attendance.places.saveRetention({ retentionDays: 30 }),
  'attendance.day.get': (c) => c.attendance.day.get({ personId: ID, date: DAY }),
  'attendance.selfie.view': (c) => c.attendance.selfie.view({ punchId: ID }),
  'attendance.team.grid': (c) => c.attendance.team.grid({ from: DAY, to: '2026-11-19' }),
  'attendance.regularisations.request': (c) =>
    c.attendance.regularisations.request({
      workDate: DAY,
      kind: 'wfh',
      reason: 'Router test request',
    }),
  'attendance.regularisations.list': (c) => c.attendance.regularisations.list(),
  'attendance.claims.list': (c) =>
    c.attendance.claims.list({ from: '2026-11-01', to: '2026-11-30' }),
  'attendance.claims.export': (c) =>
    c.attendance.claims.export({ from: '2026-11-01', to: '2026-11-30' }),
  'attendance.shifts.list': (c) => c.attendance.shifts.list(),
  'attendance.shifts.save': (c) =>
    c.attendance.shifts.save({
      code: 'TST',
      name: 'Router test',
      effectiveFrom: DAY,
      startTime: '09:00',
      endTime: '17:00',
      breaks: [],
    }),
  'attendance.shifts.setActive': (c) => c.attendance.shifts.setActive({ id: ID, active: false }),
  'attendance.patterns.list': (c) => c.attendance.patterns.list(),
  'attendance.patterns.save': (c) =>
    c.attendance.patterns.save({
      code: 'TST',
      name: 'Router test',
      effectiveFrom: DAY,
      offDays: [],
    }),
  'attendance.roster.list': (c) => c.attendance.roster.list(),
  'attendance.roster.targets': (c) => c.attendance.roster.targets(),
  'attendance.roster.assign': (c) =>
    c.attendance.roster.assign({
      targetType: 'default',
      targetId: null,
      shiftId: ID,
      weekPatternId: ID,
      effectiveFrom: DAY,
    }),
  'attendance.roster.end': (c) => c.attendance.roster.end({ id: ID, effectiveTo: DAY }),
  'attendance.boundaries.list': (c) => c.attendance.boundaries.list(),
  'attendance.boundaries.save': (c) =>
    c.attendance.boundaries.save({
      locationId: ID,
      centreLat: 18.5,
      centreLng: 73.8,
      radiusM: 100,
    }),
  'attendance.policy.get': (c) => c.attendance.policy.get(),
  'attendance.recompute.run': (c) =>
    c.attendance.recompute.run({ personIds: [ID], from: DAY, to: DAY }),
};

/** Procedures an employee (own attendance only) may call; every other one must be refused. */
const employeeMay = new Set([
  'attendance.clock',
  'attendance.me.status',
  'attendance.me.punch',
  'attendance.me.consent',
  'attendance.me.month',
  'attendance.me.acceptNotice',
  'attendance.me.checkIn',
  // Their own requests, and in the list of unapproved work their own days.
  'attendance.duty.mine',
  'attendance.duty.minimum',
  'attendance.duty.request',
  'attendance.duty.unapproved',
  // Their reports and proposals (none for an employee), and their own answer to one.
  'attendance.duty.reports',
  'attendance.duty.proposed',
  'attendance.duty.answer',
  // Their own rest days only.
  'attendance.duty.restDays',
  // Their own day and photo only: the services refuse anyone else's.
  'attendance.places.day',
  'attendance.places.photo',
  'attendance.day.get',
  'attendance.regularisations.request',
  'attendance.regularisations.list',
  'attendance.claims.list',
]);

describe.skipIf(!gate.available)('attendance router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedAttendanceForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'manager', 'hiring_manager');
  }, 180_000);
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('attendance.'));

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

  it('refuses an employee on every procedure outside their own attendance', async () => {
    const employee = as('employee');
    for (const path of paths().filter((p) => !employeeMay.has(p))) {
      expect(await code(calls[path]!(employee)), path).toBe('FORBIDDEN');
    }
  });

  it('refuses roster, location, export and recompute to a manager with team scope', async () => {
    const manager = as('manager');
    for (const path of [
      'attendance.shifts.save',
      'attendance.shifts.setActive',
      'attendance.patterns.save',
      'attendance.roster.targets',
      'attendance.roster.assign',
      'attendance.roster.end',
      'attendance.boundaries.save',
      'attendance.places.saveRetention',
      'attendance.claims.export',
      'attendance.recompute.run',
      'attendance.selfie.view',
      'attendance.duty.sentBack',
      'attendance.duty.closeSentBack',
    ]) {
      expect(await code(calls[path]!(manager)), path).toBe('FORBIDDEN');
    }
  });

  it('lets HR and a manager use the screens’ read procedures, and keeps the team view off self-only roles', async () => {
    const hr = as('hradmin');
    expect((await hr.attendance.shifts.list()).length).toBeGreaterThan(0);
    expect((await hr.attendance.patterns.list()).length).toBeGreaterThan(0);
    expect((await hr.attendance.policy.get()).matrix?.fields.length).toBeGreaterThan(10);
    expect((await hr.attendance.boundaries.list()).length).toBeGreaterThan(0);
    const manager = as('manager');
    const grid = await manager.attendance.team.grid({ from: DAY, to: '2026-11-19' });
    expect(grid.people.length).toBeGreaterThan(0);
    expect(await code(as('employee').attendance.team.grid({ from: DAY, to: '2026-11-19' }))).toBe(
      'FORBIDDEN',
    );
  });

  it('punches for the signed-in person only, and a retried key returns the first punch', async () => {
    const employee = as('employee');
    const first = await employee.attendance.me.punch({
      idempotencyKey: 'router-punch-0001',
      source: 'phone',
    });
    const again = await employee.attendance.me.punch({
      idempotencyKey: 'router-punch-0001',
      source: 'phone',
    });
    expect(again.punchId).toBe(first.punchId);
    expect(again.duplicate).toBe(true);
    const status = await employee.attendance.me.status();
    expect(status.punches).toHaveLength(1);
  });
});
