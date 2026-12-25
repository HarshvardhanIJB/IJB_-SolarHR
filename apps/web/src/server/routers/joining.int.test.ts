import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { seedJoiningForTest } from '@solarhr/module-joining/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2030-01-15';
const SIGNATURE = {
  method: 'typed' as const,
  typedName: 'Nobody Demo',
  consentAccepted: true as const,
};

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'joining.me.welcome': (c) => c.joining.me.welcome(),
  'joining.me.welcomeOpen': (c) => c.joining.me.welcomeOpen(),
  'joining.me.completeTask': (c) => c.joining.me.completeTask({ taskId: ID }),
  'joining.me.policies': (c) => c.joining.me.policies(),
  'joining.me.openPolicy': (c) => c.joining.me.openPolicy({ ackId: ID }),
  'joining.me.prepareUndertaking': (c) => c.joining.me.prepareUndertaking({ ackId: ID }),
  'joining.me.signPolicy': (c) => c.joining.me.signPolicy({ ackId: ID, signature: SIGNATURE }),
  'joining.me.signReport': (c) => c.joining.me.signReport({ signature: SIGNATURE }),
  'joining.me.reportLink': (c) => c.joining.me.reportLink(),
  'joining.task.mine': (c) => c.joining.task.mine({}),
  'joining.task.complete': (c) => c.joining.task.complete({ taskId: ID }),
  'joining.task.notNeeded': (c) =>
    c.joining.task.notNeeded({ taskId: ID, reason: 'Not needed here.' }),
  'joining.task.reassign': (c) => c.joining.task.reassign({ taskId: ID, userId: ID }),
  'joining.task.assignable': (c) => c.joining.task.assignable(),
  'joining.task.refresh': (c) => c.joining.task.refresh({ joiningId: ID }),
  'joining.report.record': (c) =>
    c.joining.report.record({
      joiningId: ID,
      reportedDate: DATE,
      reportedTime: '09:30',
      place: 'The office',
    }),
  'joining.report.confirm': (c) => c.joining.report.confirm({ joiningId: ID }),
  'joining.report.link': (c) => c.joining.report.link({ joiningId: ID }),
  'joining.conversion.prepare': (c) =>
    c.joining.conversion.prepare({
      joiningId: ID,
      workEmail: 'nobody@demo.solarhr.test',
      employmentType: 'permanent',
      contribution: { mode: 'later' },
    }),
  'joining.conversion.withdraw': (c) => c.joining.conversion.withdraw({ joiningId: ID }),
  'joining.policy.tracker': (c) => c.joining.policy.tracker({}),
  'joining.policy.library': (c) => c.joining.policy.library(),
  'joining.policy.save': (c) =>
    c.joining.policy.save({
      key: 'e2e_test_policy',
      title: 'A test policy',
      description: '',
      kind: 'document',
      requiresAcknowledgement: true,
      conditions: [],
      timing: 'before_joining',
      sortOrder: 1,
      effectiveFrom: DATE,
    }),
  'joining.policy.request': (c) =>
    c.joining.policy.request({ policyVersionId: ID, personIds: [ID] }),
  'joining.policy.status': (c) => c.joining.policy.status({ policyVersionId: ID }),
  'joining.policy.requestUpload': (c) =>
    c.joining.policy.requestUpload({ policyId: ID, fileName: 'policy.pdf', sizeBytes: 100 }),
  'joining.policy.completeUpload': (c) =>
    c.joining.policy.completeUpload({
      policyId: ID,
      intentId: ID,
      summary: '',
      effectiveFrom: DATE,
    }),
  'joining.policy.addTemplateVersion': (c) =>
    c.joining.policy.addTemplateVersion({
      policyId: ID,
      templateKey: 'joining_undertaking_conflict',
      summary: '',
      effectiveFrom: DATE,
    }),
  'joining.probation.tracker': (c) => c.joining.probation.tracker({}),
  'joining.probation.record': (c) => c.joining.probation.record({ employmentId: ID }),
  'joining.probation.review': (c) =>
    c.joining.probation.review({
      employmentId: ID,
      recommendation: 'confirm',
      reason: 'Doing well so far.',
    }),
  'joining.probation.withdrawReview': (c) => c.joining.probation.withdrawReview({ reviewId: ID }),
  'joining.probation.letterLink': (c) => c.joining.probation.letterLink({ letterId: ID }),
  'joining.settings.get': (c) => c.joining.settings.get(),
  'joining.settings.update': (c) =>
    c.joining.settings.update({
      taskReminderDays: [3, 1],
      policyReminderDays: [3, 1],
      probationReminderDays: [30, 7],
      probationDueSoonDays: 30,
      welcomeDaysAfterJoining: 14,
      probationMaxTotalMonths: 12,
      signingWindowDays: 30,
    }),
  'joining.settings.saveTaskTemplate': (c) =>
    c.joining.settings.saveTaskTemplate({
      key: 'e2e_test_task',
      title: 'A test task',
      description: '',
      ownerKind: 'hr',
      dueOffsetDays: -1,
      conditions: [],
      blocksConversion: false,
      sortOrder: 1,
      effectiveFrom: DATE,
    }),
  'joining.settings.retireTaskTemplate': (c) =>
    c.joining.settings.retireTaskTemplate({ key: 'laptop', effectiveTo: DATE }),
  'joining.settings.savePlan': (c) =>
    c.joining.settings.savePlan({
      key: 'e2e_test_plan',
      title: 'A test plan',
      items: [{ when: 'first_day', text: 'Say hello.' }],
      sortOrder: 1,
      effectiveFrom: DATE,
    }),
  'joining.list': (c) => c.joining.list({}),
  'joining.get': (c) => c.joining.get({ joiningId: ID }),
  'joining.postpone': (c) =>
    c.joining.postpone({ joiningId: ID, newDate: DATE, reason: 'Notice period is longer.' }),
  'joining.didNotJoin': (c) => c.joining.didNotJoin({ joiningId: ID, reason: 'Took another job.' }),
  'joining.undoDidNotJoin': (c) =>
    c.joining.undoDidNotJoin({ joiningId: ID, reason: 'Marked the wrong person.' }),
  'joining.arrangements': (c) =>
    c.joining.arrangements({ joiningId: ID, place: 'The office', time: '09:30' }),
  'joining.links': (c) => c.joining.links({ personId: ID }),
  'joining.buddyOptions': (c) => c.joining.buddyOptions({ joiningId: ID }),
  'joining.assignBuddy': (c) => c.joining.assignBuddy({ joiningId: ID, personId: ID }),
};

const mePaths = Object.keys(calls).filter((p) => p.startsWith('joining.me.'));
/** Open to any signed-in staff member by design: their own tasks and policies need no permission, and a link says nothing. */
const openToStaff = [
  'joining.task.mine',
  'joining.links',
  'joining.me.policies',
  // A yes/no question the section's tabs ask of everyone: "no" is the answer for a non-joiner.
  'joining.me.welcomeOpen',
];

describe.skipIf(!gate.available)('joining router permissions (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    storage = await createTestObjectStore();
    await seedJoiningForTest(t, { store: storage.store });
  }, 180_000);
  afterAll(async () => {
    await storage?.cleanup?.();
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('joining.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
  });

  it('refuses staff without joining permissions on every procedure but their own tasks (forbidden or not found, never data)', async () => {
    for (const who of ['employee', 'interviewer']) {
      const caller = as(who);
      for (const path of paths()) {
        const result = await code(calls[path]!(caller));
        if (openToStaff.includes(path)) expect(result, `${who} ${path}`).toBe('OK');
        else expect(['FORBIDDEN', 'NOT_FOUND'], `${who} ${path}: ${result}`).toContain(result);
      }
    }
    // Their own tasks: none, and no data of anyone else.
    expect((await as('employee').joining.task.mine({})).tasks).toEqual([]);
    expect(await as('employee').joining.links({ personId: ID })).toEqual({
      joiningId: null,
      probationEmploymentId: null,
    });
  });

  it('refuses candidates on every staff procedure and shows a candidate with no joining nothing', async () => {
    const candidate = as('candidate');
    for (const path of paths().filter((p) => !mePaths.includes(p))) {
      const result = await code(calls[path]!(candidate));
      expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
    for (const path of mePaths) {
      const result = await code(calls[path]!(candidate));
      expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
  });

  it('lets HR read, and keeps the settings and the approvals of conversions for those who hold the permission', async () => {
    const admin = as('hradmin');
    for (const path of [
      'joining.settings.get',
      'joining.list',
      'joining.policy.tracker',
      'joining.policy.library',
      'joining.probation.tracker',
    ]) {
      expect(await code(calls[path]!(admin)), path).toBe('OK');
    }
    expect((await admin.joining.settings.get()).settings.probationMaxTotalMonths).toBeGreaterThan(
      0,
    );
    // The HR executive works the desk but may not change the settings.
    const exec = as('hrexec');
    expect(await code(exec.joining.list({}))).toBe('OK');
    expect(await code(calls['joining.settings.update']!(exec))).toBe('FORBIDDEN');
    expect(await code(calls['joining.settings.saveTaskTemplate']!(exec))).toBe('FORBIDDEN');
    // A joining that does not exist is "not found" for everyone who may look.
    expect(await code(calls['joining.get']!(exec))).toBe('NOT_FOUND');
    expect(await code(calls['joining.postpone']!(exec))).toBe('NOT_FOUND');
    expect(await code(calls['joining.conversion.prepare']!(exec))).toBe('NOT_FOUND');
  });

  it('gives a manager the probation of their own line only', async () => {
    const manager = as('manager');
    expect(await code(calls['joining.probation.tracker']!(manager))).toBe('OK');
    expect(await code(calls['joining.list']!(manager))).toBe('FORBIDDEN');
    expect(await code(calls['joining.probation.record']!(manager))).toBe('NOT_FOUND');
  });
});
