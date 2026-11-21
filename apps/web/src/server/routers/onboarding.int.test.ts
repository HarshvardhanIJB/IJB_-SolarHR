import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedOnboardingForTest } from '@solarhr/module-onboarding/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2030-01-15';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'onboarding.candidate.case': (c) => c.onboarding.candidate.case(),
  'onboarding.candidate.section': (c) => c.onboarding.candidate.section({ key: 'personal' }),
  'onboarding.candidate.taxAmounts': (c) => c.onboarding.candidate.taxAmounts(),
  'onboarding.candidate.save': (c) =>
    c.onboarding.candidate.save({ key: 'personal', data: { firstJob: true } }),
  'onboarding.candidate.submit': (c) => c.onboarding.candidate.submit({ key: 'personal' }),
  'onboarding.candidate.agreement': (c) =>
    c.onboarding.candidate.agreement({ kind: 'data_protection' }),
  'onboarding.candidate.document.get': (c) =>
    c.onboarding.candidate.document.get({ key: 'doc:pan_card' }),
  'onboarding.candidate.document.requestUpload': (c) =>
    c.onboarding.candidate.document.requestUpload({
      key: 'doc:pan_card',
      fileName: 'pan.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 100,
    }),
  'onboarding.candidate.document.completeUpload': (c) =>
    c.onboarding.candidate.document.completeUpload({ key: 'doc:pan_card', intentId: ID }),
  'onboarding.candidate.document.link': (c) =>
    c.onboarding.candidate.document.link({ key: 'doc:pan_card', documentId: ID }),
  'onboarding.candidate.document.toFollow': (c) =>
    c.onboarding.candidate.document.toFollow({ key: 'doc:pan_card' }),
  'onboarding.candidate.form.prepare': (c) =>
    c.onboarding.candidate.form.prepare({ kind: 'pf_declaration' }),
  'onboarding.candidate.form.preview': (c) =>
    c.onboarding.candidate.form.preview({ kind: 'pf_declaration' }),
  'onboarding.candidate.form.sign': (c) =>
    c.onboarding.candidate.form.sign({
      kind: 'pf_declaration',
      signature: { method: 'typed', typedName: 'Nobody Demo', consentAccepted: true },
    }),
  'onboarding.candidate.form.link': (c) =>
    c.onboarding.candidate.form.link({ kind: 'pf_declaration' }),
  'onboarding.assisted.save': (c) =>
    c.onboarding.assisted.save({ caseId: ID, key: 'personal', data: {} }),
  'onboarding.assisted.submit': (c) =>
    c.onboarding.assisted.submit({ caseId: ID, key: 'personal' }),
  'onboarding.assisted.uploadType': (c) =>
    c.onboarding.assisted.uploadType({ caseId: ID, key: 'doc:pan_card' }),
  'onboarding.assisted.requestUpload': (c) =>
    c.onboarding.assisted.requestUpload({
      caseId: ID,
      key: 'doc:pan_card',
      fileName: 'pan.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 100,
    }),
  'onboarding.assisted.completeUpload': (c) =>
    c.onboarding.assisted.completeUpload({ caseId: ID, key: 'doc:pan_card', intentId: ID }),
  'onboarding.assisted.toFollow': (c) =>
    c.onboarding.assisted.toFollow({ caseId: ID, key: 'doc:pan_card' }),
  'onboarding.assisted.prepareForm': (c) =>
    c.onboarding.assisted.prepareForm({ caseId: ID, kind: 'pf_declaration' }),
  'onboarding.assisted.recordPaperForm': (c) =>
    c.onboarding.assisted.recordPaperForm({ caseId: ID, kind: 'pf_declaration' }),
  'onboarding.settings.get': (c) => c.onboarding.settings.get(),
  'onboarding.settings.update': (c) =>
    c.onboarding.settings.update({
      toFollowDays: 30,
      dueDaysBeforeJoining: 3,
      reminderDays: [3, 1],
      fyStartMonth: 4,
      minorAgeYears: 18,
    }),
  'onboarding.settings.saveChecklistItem': (c) =>
    c.onboarding.settings.saveChecklistItem({
      key: 'e2e_test_item',
      label: 'A test document',
      hint: '',
      category: 'other',
      relatesTo: null,
      mandatory: true,
      documentTypeKey: 'onboarding_other',
      fileKinds: ['pdf'],
      originalRequired: false,
      toFollowAllowed: false,
      conditions: [],
      sortOrder: 1,
      effectiveFrom: DATE,
    }),
  'onboarding.settings.retireChecklistItem': (c) =>
    c.onboarding.settings.retireChecklistItem({ key: 'pan_card', effectiveTo: DATE }),
  'onboarding.settings.addWording': (c) =>
    c.onboarding.settings.addWording({
      kind: 'data_protection',
      version: 'test-1',
      title: 'A test wording',
      body: 'A test wording of some length so that it is accepted by the check.',
      effectiveFrom: DATE,
    }),
  'onboarding.settings.saveTaxHead': (c) =>
    c.onboarding.settings.saveTaxHead({
      key: 'test_head',
      label: 'A test head',
      hint: '',
      regimes: ['old'],
      sortOrder: 1,
      effectiveFrom: DATE,
    }),
  'onboarding.settings.saveInsuranceRule': (c) =>
    c.onboarding.settings.saveInsuranceRule({
      relation: 'cousin',
      label: 'Cousin',
      maxAgeYears: null,
      maxCount: null,
      effectiveFrom: DATE,
    }),
  'onboarding.list': (c) => c.onboarding.list({}),
  'onboarding.case': (c) => c.onboarding.case({ caseId: ID }),
  'onboarding.item': (c) => c.onboarding.item({ caseId: ID, key: 'personal' }),
  'onboarding.decide': (c) =>
    c.onboarding.decide({ caseId: ID, key: 'personal', decision: 'accept' }),
  'onboarding.originalSeen': (c) => c.onboarding.originalSeen({ caseId: ID, key: 'doc:pan_card' }),
  'onboarding.reopen': (c) =>
    c.onboarding.reopen({ caseId: ID, scope: 'case', reason: 'Please look at it again.' }),
  'onboarding.documentLink': (c) =>
    c.onboarding.documentLink({ caseId: ID, key: 'doc:pan_card', documentId: ID }),
  'onboarding.formLink': (c) => c.onboarding.formLink({ caseId: ID, kind: 'pf_declaration' }),
  'onboarding.formPreview': (c) => c.onboarding.formPreview({ caseId: ID, kind: 'pf_declaration' }),
  'onboarding.reveal': (c) =>
    c.onboarding.reveal({ caseId: ID, recordId: ID, reason: 'Comparing with the card.' }),
  'onboarding.forApplication': (c) => c.onboarding.forApplication({ applicationId: ID }),
  'onboarding.start': (c) => c.onboarding.start({ applicationId: ID }),
  'onboarding.refreshChecklist': (c) => c.onboarding.refreshChecklist({ caseId: ID }),
  'onboarding.cancel': (c) =>
    c.onboarding.cancel({ caseId: ID, reason: 'The offer was withdrawn.' }),
};

const candidatePaths = Object.keys(calls).filter((p) => p.startsWith('onboarding.candidate.'));
/** Read what the settings screen shows: any holder of the case permission may. */
const readableByHr = ['onboarding.settings.get', 'onboarding.list', 'onboarding.forApplication'];

describe.skipIf(!gate.available)('onboarding router permissions (database)', () => {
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
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('onboarding.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
    }
  });

  it('refuses staff without onboarding permissions on every staff procedure (forbidden or not found, never data)', async () => {
    for (const who of ['employee', 'interviewer']) {
      const caller = as(who);
      for (const path of paths().filter((p) => !candidatePaths.includes(p))) {
        const result = await code(calls[path]!(caller));
        expect(['FORBIDDEN', 'NOT_FOUND'], `${who} ${path}: ${result}`).toContain(result);
      }
    }
  });

  it('refuses candidates on every staff procedure, and staff on every candidate one', async () => {
    const candidate = as('candidate');
    for (const path of paths().filter((p) => !candidatePaths.includes(p))) {
      const result = await code(calls[path]!(candidate));
      expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
    for (const path of candidatePaths) {
      expect(await code(calls[path]!(as('hradmin'))), path).toBe('FORBIDDEN');
    }
    // A candidate with no case sees "none" and "not found" for anything of a case.
    expect(await candidate.onboarding.candidate.case()).toBeNull();
    expect(await code(calls['onboarding.candidate.section']!(candidate))).toBe('NOT_FOUND');
    expect(await code(calls['onboarding.candidate.save']!(candidate))).toBe('NOT_FOUND');
    expect(await code(calls['onboarding.candidate.document.link']!(candidate))).toBe('NOT_FOUND');
    expect(await code(calls['onboarding.candidate.form.sign']!(candidate))).toBe('NOT_FOUND');
  });

  it('lets HR read, but keeps the settings and the decisions for those who hold the permission', async () => {
    const hr = as('hradmin');
    for (const path of readableByHr) {
      expect(await code(calls[path]!(hr)), path).toBe('OK');
    }
    expect((await hr.onboarding.settings.get()).settings.toFollowDays).toBeGreaterThan(0);
    // The HR executive may work the desk but not change the settings.
    const exec = as('hrexec');
    expect(await code(exec.onboarding.list({}))).toBe('OK');
    expect(await code(calls['onboarding.settings.update']!(exec))).toBe('FORBIDDEN');
    expect(await code(calls['onboarding.settings.saveChecklistItem']!(exec))).toBe('FORBIDDEN');
    // A case that does not exist is "not found" for everyone who may look.
    expect(await code(calls['onboarding.case']!(exec))).toBe('NOT_FOUND');
    expect(await code(calls['onboarding.decide']!(exec))).toBe('NOT_FOUND');
  });
});
