import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedRecruitmentForTest } from '@solarhr/module-recruitment/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2030-01-15';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'interviews.rounds.list': (c) => c.interviews.rounds.list({ openingId: ID }),
  'interviews.rounds.save': (c) =>
    c.interviews.rounds.save({
      id: null,
      round: { name: 'Nope', durationMinutes: 30, mode: 'phone' },
    }),
  'interviews.rounds.setActive': (c) => c.interviews.rounds.setActive({ id: ID, active: false }),
  'interviews.rounds.move': (c) => c.interviews.rounds.move({ id: ID, direction: 'up' }),
  'interviews.templates.list': (c) => c.interviews.templates.list(),
  'interviews.templates.save': (c) =>
    c.interviews.templates.save({
      id: null,
      template: { name: 'Nope', competencies: [{ name: 'One' }] } as never,
    }),
  'interviews.templates.setActive': (c) =>
    c.interviews.templates.setActive({ id: ID, active: false }),
  'interviews.scorecard.feedback': (c) => c.interviews.scorecard.feedback({ applicationId: ID }),
  'interviews.scorecard.saveDraft': (c) =>
    c.interviews.scorecard.saveDraft({ interviewId: ID, ratings: {} }),
  'interviews.scorecard.submit': (c) =>
    c.interviews.scorecard.submit({ interviewId: ID, ratings: {}, recommendation: 'hire' }),
  'interviews.scorecard.amend': (c) =>
    c.interviews.scorecard.amend({ scorecardId: ID, note: 'Something to add' }),
  'interviews.decision.list': (c) => c.interviews.decision.list({ applicationId: ID }),
  'interviews.decision.propose': (c) =>
    c.interviews.decision.propose({
      applicationId: ID,
      decision: 'hire',
      rationale: 'A fair reason here.',
    }),
  'interviews.decision.withdraw': (c) => c.interviews.decision.withdraw({ id: ID }),
  'interviews.screening.list': (c) => c.interviews.screening.list({ openingId: ID }),
  'interviews.screening.save': (c) => c.interviews.screening.save({ openingId: ID, questions: [] }),
  'interviews.screening.forApplication': (c) =>
    c.interviews.screening.forApplication({ applicationId: ID }),
  'interviews.screening.forApplicant': (c) =>
    c.interviews.screening.forApplicant({ slug: 'nothing-here' }),
  'interviews.assessments.list': (c) => c.interviews.assessments.list({ applicationId: ID }),
  'interviews.assessments.send': (c) =>
    c.interviews.assessments.send({
      applicationId: ID,
      title: 'Exercise one',
      link: 'https://tests.example.test/a',
      deadlineDate: DATE,
    }),
  'interviews.assessments.recordResult': (c) =>
    c.interviews.assessments.recordResult({ id: ID, score: 3 }),
  'interviews.assessments.cancel': (c) => c.interviews.assessments.cancel({ id: ID }),
  'interviews.assessments.fileUrl': (c) => c.interviews.assessments.fileUrl({ id: ID }),
  'interviews.checks.settings.get': (c) => c.interviews.checks.settings.get(),
  'interviews.checks.settings.set': (c) =>
    c.interviews.checks.settings.set({ openingId: null, referencesRequired: 1 }),
  'interviews.checks.references.list': (c) =>
    c.interviews.checks.references.list({ applicationId: ID }),
  'interviews.checks.references.add': (c) =>
    c.interviews.checks.references.add({
      applicationId: ID,
      name: 'Nope Referee',
      relationship: 'Manager',
      email: 'nope@example.test',
    }),
  'interviews.checks.references.outcome': (c) =>
    c.interviews.checks.references.outcome({ id: ID, outcome: 'positive' }),
  'interviews.checks.references.remove': (c) => c.interviews.checks.references.remove({ id: ID }),
  'interviews.checks.background.list': (c) =>
    c.interviews.checks.background.list({ applicationId: ID }),
  'interviews.checks.background.consent': (c) =>
    c.interviews.checks.background.consent({ applicationId: ID, method: 'paper' }),
  'interviews.checks.background.start': (c) =>
    c.interviews.checks.background.start({
      applicationId: ID,
      providerName: 'Demo Verify',
      checks: ['identity'],
    }),
  'interviews.checks.background.update': (c) =>
    c.interviews.checks.background.update({ id: ID, action: 'cancel' }),
  'interviews.checks.background.reportUrl': (c) =>
    c.interviews.checks.background.reportUrl({ id: ID }),
  'interviews.mine.list': (c) => c.interviews.mine.list(),
  'interviews.mine.candidate': (c) => c.interviews.mine.candidate({ interviewId: ID }),
  'interviews.mine.resumeUrl': (c) => c.interviews.mine.resumeUrl({ interviewId: ID }),
  'interviews.candidate.list': (c) => c.interviews.candidate.list(),
  'interviews.candidate.respond': (c) =>
    c.interviews.candidate.respond({ interviewId: ID, response: 'confirmed' }),
  'interviews.today': (c) => c.interviews.today(),
  'interviews.panelOptions': (c) => c.interviews.panelOptions(),
  'interviews.conflicts': (c) =>
    c.interviews.conflicts({
      applicationId: ID,
      date: DATE,
      time: '10:00',
      durationMinutes: 30,
      panelUserIds: [],
    }),
  'interviews.schedulable': (c) => c.interviews.schedulable(),
  'interviews.list': (c) => c.interviews.list(),
  'interviews.get': (c) => c.interviews.get({ id: ID }),
  'interviews.forApplication': (c) => c.interviews.forApplication({ applicationId: ID }),
  'interviews.schedule': (c) =>
    c.interviews.schedule({
      applicationId: ID,
      roundName: 'Nope round',
      date: DATE,
      time: '10:00',
      mode: 'phone',
      panel: [{ userId: ID }],
    } as never),
  'interviews.reschedule': (c) =>
    c.interviews.reschedule({ interviewId: ID, date: DATE, time: '10:00' } as never),
  'interviews.cancel': (c) =>
    c.interviews.cancel({ interviewId: ID, reason: 'No reason' } as never),
  'interviews.noShow': (c) => c.interviews.noShow({ id: ID }),
  'interviews.complete': (c) => c.interviews.complete({ id: ID }),
};

/** Procedures for the candidate's own account; every other procedure is refused to candidates. */
const candidateOwn = [
  'interviews.candidate.list',
  'interviews.candidate.respond',
  'interviews.screening.forApplicant',
];
/** The one list whose permission is panel membership: it returns the caller's own interviews (none here). */
const ownList = 'interviews.mine.list';
/** The organisation's date: any signed-in person may ask (it holds no data of anyone). */
const anyone = ['interviews.today'];

describe.skipIf(!gate.available)('interviews router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedRecruitmentForTest(t);
  }, 120_000);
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('interviews.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
    }
  });

  it('refuses staff who are not in HR and not on the record’s panel (forbidden or not found, never data)', async () => {
    for (const who of ['interviewer', 'employee', 'payroll']) {
      const caller = as(who);
      for (const path of paths().filter((p) => p !== ownList && !anyone.includes(p))) {
        const result = await code(calls[path]!(caller));
        expect(['FORBIDDEN', 'NOT_FOUND'], `${who} ${path}: ${result}`).toContain(result);
      }
      // Their own list answers, with nothing in it.
      expect((await as(who).interviews.mine.list()).items, who).toEqual([]);
    }
  });

  it('tells any signed-in person the organisation’s date, and nobody else', async () => {
    expect((await as('payroll').interviews.today()).today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await as('candidate').interviews.today()).today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('refuses candidates everywhere except their own interviews and the apply questions', async () => {
    const candidate = as('candidate');
    for (const path of paths().filter((p) => !candidateOwn.includes(p) && !anyone.includes(p))) {
      expect(['FORBIDDEN', 'NOT_FOUND'], path).toContain(await code(calls[path]!(candidate)));
    }
    expect(await candidate.interviews.candidate.list()).toEqual([]);
    expect(await code(calls['interviews.candidate.respond']!(candidate))).toBe('NOT_FOUND');
    expect(await code(calls['interviews.screening.forApplicant']!(candidate))).toBe('NOT_FOUND');
    for (const path of candidateOwn.filter((p) => p !== 'interviews.screening.forApplicant')) {
      expect(await code(calls[path]!(as('hradmin'))), path).toBe('FORBIDDEN');
    }
    expect(await code(calls['interviews.screening.forApplicant']!(as('hradmin')))).toBe(
      'FORBIDDEN',
    );
  });

  it('lets HR use the screens’ read procedures and refuses what only an administrator may change', async () => {
    const hr = as('hradmin');
    expect((await hr.interviews.rounds.list({ openingId: null })).length).toBeGreaterThan(0);
    expect((await hr.interviews.templates.list()).templates.length).toBeGreaterThan(0);
    expect((await hr.interviews.checks.settings.get()).organisation).toBe(0);
    expect((await hr.interviews.list()).items).toEqual([]);
    expect(Array.isArray(await hr.interviews.panelOptions())).toBe(true);
    // The HR executive works with interviews but does not change the settings.
    const exec = as('hrexec');
    expect(
      await code(
        exec.interviews.rounds.save({
          id: null,
          round: { name: 'Nope', durationMinutes: 30, mode: 'phone' },
        }),
      ),
    ).toBe('NOT_FOUND');
    expect(await code(exec.interviews.templates.list())).toBe('OK');
    expect(await code(calls['interviews.checks.settings.set']!(exec))).toBe('NOT_FOUND');
  });
});
