import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole, seedPerformanceForTest } from '@solarhr/module-performance/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const CYCLE = {
  name: 'Router test cycle',
  periodStart: '2026-04-01',
  periodEnd: '2027-03-31',
  cutoffDate: '2026-09-30',
  goalLockDate: '2026-12-31',
  selfDueOn: '2027-04-10',
  peerDueOn: '2027-04-17',
  managerDueOn: '2027-04-24',
  calibrationDueOn: '2027-05-01',
  plannedReleaseOn: '2027-05-08',
  reminderDays: 3,
};
const PAYLOAD = { answers: {}, rating: null };

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'performance.colleagues.get': (c) => c.performance.colleagues.get({ personId: ID }),
  'performance.colleagues.search': (c) => c.performance.colleagues.search({ q: 'Asha' }),
  'performance.goals.today': (c) => c.performance.goals.today(),
  'performance.goals.list': (c) => c.performance.goals.list({ view: 'mine' }),
  'performance.goals.tree': (c) => c.performance.goals.tree(),
  'performance.goals.get': (c) => c.performance.goals.get({ id: ID }),
  'performance.goals.change': (c) => c.performance.goals.change({ id: ID }),
  // A company goal: only the people who set the organisation's goals may.
  'performance.goals.create': (c) =>
    c.performance.goals.create({
      level: 'company',
      title: 'Router test goal',
      unit: 'count',
      startValue: '0',
      targetValue: '10',
      weight: 10,
      dueDate: '2027-03-31',
    }),
  'performance.goals.update': (c) =>
    c.performance.goals.update({ id: ID, patch: { weight: 20 }, reason: 'Router test change' }),
  'performance.goals.checkIn': (c) =>
    c.performance.goals.checkIn({ goalId: ID, value: '5', confidence: 'on_track' }),
  'performance.cycles.list': (c) => c.performance.cycles.list(),
  'performance.cycles.get': (c) => c.performance.cycles.get({ id: ID }),
  'performance.cycles.options': (c) => c.performance.cycles.options(),
  'performance.cycles.preview': (c) =>
    c.performance.cycles.preview({
      cutoffDate: '2026-09-30',
      filter: { departmentIds: [], gradeIds: [], legalEntityIds: [] },
    }),
  'performance.cycles.drift': (c) => c.performance.cycles.drift({ id: ID }),
  'performance.cycles.create': (c) => c.performance.cycles.create(CYCLE),
  'performance.cycles.update': (c) => c.performance.cycles.update({ id: ID, cycle: CYCLE }),
  'performance.cycles.saveTemplate': (c) =>
    c.performance.cycles.saveTemplate({
      cycleId: ID,
      template: {
        name: 'Router template',
        gradeIds: [],
        questions: [],
        ratingScale: [],
        peersNamed: false,
        anonymousMin: 3,
        peersMin: 1,
        peersMax: 3,
      },
    }),
  'performance.cycles.deleteTemplate': (c) => c.performance.cycles.deleteTemplate({ id: ID }),
  'performance.cycles.open': (c) => c.performance.cycles.open({ id: ID }),
  'performance.cycles.startCalibration': (c) => c.performance.cycles.startCalibration({ id: ID }),
  'performance.cycles.close': (c) => c.performance.cycles.close({ id: ID }),
  'performance.cycles.addPerson': (c) =>
    c.performance.cycles.addPerson({ cycleId: ID, personId: ID, reason: 'Router test joiner' }),
  'performance.cycles.excludePerson': (c) =>
    c.performance.cycles.excludePerson({ reviewId: ID, reason: 'Router test leaver' }),
  'performance.cycles.includePerson': (c) =>
    c.performance.cycles.includePerson({ reviewId: ID, reason: 'Router test return' }),
  'performance.cycles.setManager': (c) =>
    c.performance.cycles.setManager({ reviewId: ID, managerPersonId: ID, reason: 'Router test' }),
  'performance.cycles.release': (c) => c.performance.cycles.release({ id: ID }),
  'performance.cycles.amend': (c) =>
    c.performance.cycles.amend({ reviewId: ID, field: 'rating', value: 3, reason: 'Router test' }),
  'performance.reviews.mine': (c) => c.performance.reviews.mine(),
  'performance.reviews.get': (c) => c.performance.reviews.get({ reviewId: ID }),
  'performance.reviews.team': (c) => c.performance.reviews.team(),
  'performance.reviews.saveSelf': (c) =>
    c.performance.reviews.saveSelf({ reviewId: ID, payload: PAYLOAD, submit: false }),
  'performance.reviews.saveManager': (c) =>
    c.performance.reviews.saveManager({ reviewId: ID, payload: PAYLOAD, submit: false }),
  'performance.reviews.nominate': (c) =>
    c.performance.reviews.nominate({ reviewId: ID, peerPersonId: ID }),
  'performance.reviews.withdraw': (c) => c.performance.reviews.withdraw({ nominationId: ID }),
  'performance.reviews.decidePeer': (c) =>
    c.performance.reviews.decidePeer({ nominationId: ID, decision: 'approved' }),
  'performance.reviews.acknowledge': (c) => c.performance.reviews.acknowledge({ reviewId: ID }),
  'performance.reviews.peers.list': (c) => c.performance.reviews.peers.list(),
  'performance.reviews.peers.save': (c) =>
    c.performance.reviews.peers.save({ nominationId: ID, payload: PAYLOAD, submit: false }),
  'performance.calibration.view': (c) => c.performance.calibration.view({ cycleId: ID }),
  'performance.calibration.adjust': (c) =>
    c.performance.calibration.adjust({ reviewId: ID, rating: 3, reason: 'Router test reason' }),
  'performance.feedback.mine': (c) => c.performance.feedback.mine(),
  'performance.feedback.about': (c) => c.performance.feedback.about({ personId: ID }),
  'performance.feedback.give': (c) =>
    c.performance.feedback.give({
      toPersonId: ID,
      kind: 'praise',
      body: 'Router test praise',
      shareWithManager: false,
    }),
  'performance.oneOnOnes.list': (c) => c.performance.oneOnOnes.list(),
  'performance.oneOnOnes.create': (c) => c.performance.oneOnOnes.create({ reportPersonId: ID }),
  'performance.oneOnOnes.note': (c) =>
    c.performance.oneOnOnes.note({ meetingId: ID, kind: 'private', body: 'Router test note' }),
  'performance.work': (c) => c.performance.work(),
};

/** What every staff role may call: their own goals, review, feedback and notes. */
const everyone = Object.keys(calls).filter(
  (k) =>
    !k.startsWith('performance.cycles.') &&
    !k.startsWith('performance.calibration.') &&
    ![
      'performance.reviews.team',
      'performance.reviews.saveManager',
      'performance.reviews.decidePeer',
      'performance.goals.create',
    ].includes(k),
);
const cycleRead = ['performance.cycles.list', 'performance.cycles.get'];
const cycleManage = Object.keys(calls).filter(
  (k) =>
    k.startsWith('performance.cycles.') &&
    !cycleRead.includes(k) &&
    !['performance.cycles.release', 'performance.cycles.amend'].includes(k),
);
const cycleRelease = ['performance.cycles.release', 'performance.cycles.amend'];
const lines = ['performance.reviews.team', 'performance.calibration.view'];
const manager = ['performance.reviews.saveManager', 'performance.reviews.decidePeer'];

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  payroll: [],
  // A manager reads and calibrates their own line and writes their people's reviews.
  manager: [...lines, ...manager],
  // A director manages managers: the same, one level up, and sets the company's goals.
  director: [...lines, ...manager, ...cycleRead, 'performance.goals.create'],
  hrexec: [...lines, ...cycleRead, ...cycleManage, 'performance.goals.create'],
  hradmin: [
    ...lines,
    ...cycleRead,
    ...cycleManage,
    ...cycleRelease,
    'performance.calibration.adjust',
    'performance.goals.create',
  ],
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('performance router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedPerformanceForTest(t);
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('performance.'));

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
        const allowed = everyone.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    }, 120_000);
  }

  it('answers an id that is not a record with "not found", never "forbidden"', async () => {
    const caller = as('employee');
    expect(await code(caller.performance.goals.get({ id: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.performance.reviews.get({ reviewId: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.performance.reviews.acknowledge({ reviewId: ID }))).toBe('NOT_FOUND');
  });

  it('keeps the numbers of a goal as text and refuses a float or a number sent as a number', async () => {
    const caller = as('hradmin');
    for (const value of ['12.5', '1e3', '']) {
      expect(
        await code(
          caller.performance.goals.create({
            level: 'company',
            title: 'Float goal',
            unit: 'count',
            startValue: '0',
            targetValue: value,
            weight: 10,
            dueDate: '2027-03-31',
          }),
        ),
        value,
      ).toBe('BAD_REQUEST');
    }
  });
});
