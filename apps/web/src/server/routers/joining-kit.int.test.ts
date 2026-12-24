import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { demoKitDefinition, demoKitForms, kitSourceNames } from '@solarhr/module-onboarding';
import { seedOnboardingForTest } from '@solarhr/module-onboarding/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const CODE = 'SUN-F03';
const FILE = { fileName: 'scan.pdf', mediaType: 'application/pdf', sizeBytes: 100 };
const SIGNATURE = {
  method: 'typed' as const,
  typedName: 'Nobody Demo',
  consentAccepted: true as const,
};

/** One well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'joiningKit.candidate.get': (c) => c.joiningKit.candidate.get(),
  'joiningKit.candidate.save': (c) => c.joiningKit.candidate.save({ values: {} }),
  'joiningKit.candidate.preview': (c) => c.joiningKit.candidate.preview({ code: CODE }),
  'joiningKit.candidate.print': (c) => c.joiningKit.candidate.print({ code: null }),
  'joiningKit.candidate.file': (c) => c.joiningKit.candidate.file({ renderId: ID }),
  'joiningKit.candidate.signedForm': (c) => c.joiningKit.candidate.signedForm({ code: CODE }),
  'joiningKit.candidate.prepare': (c) =>
    c.joiningKit.candidate.prepare({ code: CODE, slot: 'joiner' }),
  'joiningKit.candidate.sign': (c) =>
    c.joiningKit.candidate.sign({ renderId: ID, signature: SIGNATURE }),
  'joiningKit.candidate.requestScan': (c) =>
    c.joiningKit.candidate.requestScan({ code: CODE, file: FILE }),
  'joiningKit.candidate.completeScan': (c) =>
    c.joiningKit.candidate.completeScan({ code: CODE, intentId: ID }),
  'joiningKit.desk.get': (c) => c.joiningKit.desk.get({ caseId: ID }),
  'joiningKit.desk.preview': (c) => c.joiningKit.desk.preview({ caseId: ID, code: CODE }),
  'joiningKit.desk.print': (c) => c.joiningKit.desk.print({ caseId: ID, code: null }),
  'joiningKit.desk.file': (c) => c.joiningKit.desk.file({ caseId: ID, renderId: ID }),
  'joiningKit.desk.signedForm': (c) => c.joiningKit.desk.signedForm({ caseId: ID, code: CODE }),
  'joiningKit.desk.save': (c) => c.joiningKit.desk.save({ caseId: ID, values: {} }),
  'joiningKit.desk.prepare': (c) =>
    c.joiningKit.desk.prepare({ caseId: ID, code: CODE, slot: 'hr' }),
  'joiningKit.desk.requestScan': (c) =>
    c.joiningKit.desk.requestScan({ caseId: ID, code: CODE, file: FILE }),
  'joiningKit.desk.completeScan': (c) =>
    c.joiningKit.desk.completeScan({ caseId: ID, code: CODE, intentId: ID }),
  'joiningKit.desk.verify': (c) => c.joiningKit.desk.verify({ caseId: ID, code: CODE, on: true }),
  'joiningKit.desk.checklist': (c) =>
    c.joiningKit.desk.checklist({
      caseId: ID,
      code: 'SUN-F01',
      row: 'offer',
      remarks: null,
      due: null,
    }),
  'joiningKit.desk.witness': (c) =>
    c.joiningKit.desk.witness({ caseId: ID, code: 'SUN-F08', slot: 'witnessOne', userId: null }),
  'joiningKit.desk.witnessChoices': (c) => c.joiningKit.desk.witnessChoices(),
  'joiningKit.forms.get': (c) => c.joiningKit.forms.get(),
  'joiningKit.forms.saveCover': (c) => c.joiningKit.forms.saveCover({ kit: demoKitDefinition }),
  'joiningKit.forms.saveForm': (c) => c.joiningKit.forms.saveForm({ form: demoKitForms[2] }),
  'joiningKit.forms.retire': (c) => c.joiningKit.forms.retire({ code: CODE }),
  'joiningKit.forms.reorder': (c) => c.joiningKit.forms.reorder({ codes: [] }),
  'joiningKit.forms.import': (c) =>
    c.joiningKit.forms.import({ file: { kit: demoKitDefinition, forms: demoKitForms } }),
  'joiningKit.forms.export': (c) => c.joiningKit.forms.export(),
  'joiningKit.parts.mine': (c) => c.joiningKit.parts.mine(),
  'joiningKit.parts.get': (c) =>
    c.joiningKit.parts.get({ caseId: ID, code: CODE, party: 'manager' }),
  'joiningKit.parts.save': (c) =>
    c.joiningKit.parts.save({ caseId: ID, code: CODE, party: 'manager', values: {} }),
  'joiningKit.parts.prepare': (c) =>
    c.joiningKit.parts.prepare({ caseId: ID, code: CODE, party: 'manager', slot: 'manager' }),
  'joiningKit.parts.sign': (c) =>
    c.joiningKit.parts.sign({ caseId: ID, renderId: ID, signature: SIGNATURE }),
  'joiningKit.parts.file': (c) => c.joiningKit.parts.file({ caseId: ID, renderId: ID }),
};

const starts = (prefix: string) => Object.keys(calls).filter((p) => p.startsWith(prefix));
const candidatePaths = starts('joiningKit.candidate.');
const formPaths = starts('joiningKit.forms.');
const deskPaths = starts('joiningKit.desk.');

describe.skipIf(!gate.available)('joining kit router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedOnboardingForTest(t);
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

  it('registers, at start-up, what a form reads from the modules above onboarding', () => {
    expect(kitSourceNames()).toEqual(['joining.assets', 'joining.report']);
  });

  it('has a case for every procedure', () => {
    const paths = Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('joiningKit.'));
    expect(paths.sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const [path, call] of Object.entries(calls)) {
      expect(await code(call(signedOut)), path).toBe('UNAUTHORIZED');
    }
  });

  it('keeps HR’s view and the designer from staff without the permission', async () => {
    for (const who of ['employee', 'interviewer']) {
      const caller = as(who);
      for (const path of [...deskPaths, ...formPaths]) {
        expect(await code(calls[path]!(caller)), `${who} ${path}`).toBe('FORBIDDEN');
      }
      // Nothing asks anything of them: an empty queue, and no part of anyone's form.
      expect(await caller.joiningKit.parts.mine()).toEqual([]);
      for (const path of starts('joiningKit.parts.').filter((p) => !p.endsWith('.mine'))) {
        const result = await code(calls[path]!(caller));
        expect(['FORBIDDEN', 'NOT_FOUND'], `${who} ${path}: ${result}`).toContain(result);
      }
    }
  });

  it('keeps candidates to their own procedures, and staff out of those', async () => {
    const candidate = as('candidate');
    for (const path of Object.keys(calls).filter((p) => !candidatePaths.includes(p))) {
      const result = await code(calls[path]!(candidate));
      expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
    for (const path of candidatePaths) {
      expect(await code(calls[path]!(as('hradmin'))), path).toBe('FORBIDDEN');
    }
    expect(await candidate.joiningKit.candidate.get()).toEqual({ configured: false });
    for (const path of candidatePaths.filter((p) => !p.endsWith('.get'))) {
      expect(await code(calls[path]!(candidate)), path).toBe('NOT_FOUND');
    }
  });

  it('leaves the designer to whoever may change onboarding settings', async () => {
    const executive = as('hrexec');
    for (const path of formPaths) {
      expect(await code(calls[path]!(executive)), path).toBe('FORBIDDEN');
    }
    const hr = as('hradmin');
    expect((await hr.joiningKit.forms.get()).configured).toBe(false);
    await hr.joiningKit.forms.import({ file: { kit: demoKitDefinition, forms: demoKitForms } });
    const stored = await hr.joiningKit.forms.get();
    expect(stored.forms.map((f) => f.code)).toEqual(demoKitForms.map((f) => f.code));
    expect(stored.problems).toEqual([]);
    // A case that does not exist is "not found" for those who may look.
    expect(await code(calls['joiningKit.desk.get']!(executive))).toBe('NOT_FOUND');
  });
});
