import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedAssetsForTest } from '@solarhr/module-assets/testing';
import { seedOffboardingForTest } from '@solarhr/module-offboarding/testing';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/* Who may call what on the offboarding routes (WP-54). */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2030-01-15';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'offboarding.mine.get': (c) => c.offboarding.mine.get(),
  'offboarding.mine.resign': (c) => c.offboarding.mine.resign({ lastDay: DATE }),
  'offboarding.mine.withdraw': (c) => c.offboarding.mine.withdraw({ caseId: ID }),
  'offboarding.mine.interview': (c) => c.offboarding.mine.interview({ caseId: ID }),
  'offboarding.mine.answer': (c) => c.offboarding.mine.answer({ caseId: ID, answers: {} }),
  'offboarding.mine.letter': (c) => c.offboarding.mine.letter({ letterId: ID }),
  'offboarding.list': (c) => c.offboarding.list(),
  'offboarding.get': (c) => c.offboarding.get({ caseId: ID }),
  'offboarding.forPerson': (c) => c.offboarding.forPerson({ personId: ID }),
  'offboarding.options': (c) => c.offboarding.options({ personId: ID }),
  'offboarding.candidates': (c) => c.offboarding.candidates({ q: 'a' }),
  'offboarding.raise': (c) =>
    c.offboarding.raise({ personId: ID, reason: 'termination', noticeStart: DATE, lastDay: DATE }),
  'offboarding.decide': (c) => c.offboarding.decide({ caseId: ID, action: 'reject' }),
  'offboarding.resubmit': (c) => c.offboarding.resubmit({ caseId: ID }),
  'offboarding.withdraw': (c) => c.offboarding.withdraw({ caseId: ID }),
  'offboarding.dismiss': (c) => c.offboarding.dismiss({ caseId: ID, reason: 'Renewed' }),
  'offboarding.change.request': (c) =>
    c.offboarding.change.request({ caseId: ID, kind: 'withdraw', reason: 'Staying on' }),
  'offboarding.change.withdraw': (c) => c.offboarding.change.withdraw({ changeId: ID }),
  'offboarding.change.caseOf': (c) => c.offboarding.change.caseOf({ changeId: ID }),
  'offboarding.clearance.queue': (c) => c.offboarding.clearance.queue(),
  'offboarding.clearance.signOff': (c) =>
    c.offboarding.clearance.signOff({ itemId: ID, status: 'cleared' }),
  'offboarding.clearance.override': (c) =>
    c.offboarding.clearance.override({ caseId: ID, reason: 'Paying before clearance' }),
  'offboarding.clearTypedExit': (c) =>
    c.offboarding.clearTypedExit({ personId: ID, reason: 'Typed by mistake' }),
  'offboarding.settlement.open': (c) => c.offboarding.settlement.open({ caseId: ID }),
  'offboarding.restoreAccess': (c) =>
    c.offboarding.restoreAccess({ caseId: ID, reason: 'Reinstated after appeal' }),
  'offboarding.letters.signatories': (c) => c.offboarding.letters.signatories({ caseId: ID }),
  'offboarding.letters.prepare': (c) =>
    c.offboarding.letters.prepare({ caseId: ID, signerUserId: ID }),
  'offboarding.letters.sign': (c) =>
    c.offboarding.letters.sign({ letterId: ID, method: 'typed', typedName: 'Nobody Demo' }),
  'offboarding.letters.link': (c) => c.offboarding.letters.link({ letterId: ID }),
  'offboarding.interview.get': (c) => c.offboarding.interview.get({ caseId: ID }),
  'offboarding.interview.record': (c) =>
    c.offboarding.interview.record({ caseId: ID, answers: {} }),
  'offboarding.rehire': (c) =>
    c.offboarding.rehire({ caseId: ID, status: 'eligible', reason: 'Good work' }),
};

/** About the caller's own exit by design: no HR permission needed, and nothing of anyone else. */
const OWN = ['offboarding.mine.get', 'offboarding.mine.resign'];

const ROLES = ['admin', 'hradmin', 'hrexec', 'manager', 'interviewer', 'payroll', 'director'];

describe.skipIf(!gate.available)('offboarding router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedSettlementsForTest(t);
    await seedAssetsForTest(t);
    await seedOffboardingForTest(t);
  }, 300_000);
  afterAll(async () => {
    await t?.drop();
  });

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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('offboarding.'));

  it('has a case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers everywhere', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
  });

  it('refuses an employee everything but their own exit', async () => {
    const employee = as('employee');
    for (const path of paths()) {
      const result = await code(calls[path]!(employee));
      if (OWN.includes(path)) expect(result, path).toBe('OK');
      else
        expect(
          ['FORBIDDEN', 'NOT_FOUND', 'BAD_REQUEST', 'CONFLICT'],
          `${path}: ${result}`,
        ).toContain(result);
    }
    // An employee reads no exit list, no case and nobody's exit interview.
    expect(await code(employee.offboarding.list())).toBe('FORBIDDEN');
    expect(await code(employee.offboarding.clearance.queue())).toBe('FORBIDDEN');
  });

  it('gives a candidate login nothing', async () => {
    const candidate = as('candidate');
    for (const path of paths()) {
      const result = await code(calls[path]!(candidate));
      expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
  });

  it('opens the exit list only to case readers and resignation reviewers, and the queue to clearance holders', async () => {
    const list: Record<string, string> = {};
    const queue: Record<string, string> = {};
    for (const role of ROLES) {
      list[role] = await code(as(role).offboarding.list());
      queue[role] = await code(as(role).offboarding.clearance.queue());
    }
    expect(list).toEqual({
      admin: 'OK',
      hradmin: 'OK',
      hrexec: 'OK',
      manager: 'OK',
      interviewer: 'FORBIDDEN',
      payroll: 'FORBIDDEN',
      director: 'OK',
    });
    expect(queue).toEqual({
      admin: 'OK',
      hradmin: 'OK',
      hrexec: 'OK',
      manager: 'FORBIDDEN',
      interviewer: 'FORBIDDEN',
      payroll: 'OK',
      director: 'FORBIDDEN',
    });
  });
});
