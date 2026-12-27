import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedRecruitmentForTest } from '@solarhr/module-recruitment/testing';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import { seedOffersForTest } from '@solarhr/module-offers/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2030-01-15';
const proposal = { annualPay: '70000000', joiningDate: DATE };

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'offers.draft.workspace': (c) => c.offers.draft.workspace({ applicationId: ID }),
  'offers.draft.load': (c) => c.offers.draft.load({ applicationId: ID }),
  'offers.draft.evaluate': (c) => c.offers.draft.evaluate({ applicationId: ID, proposal }),
  'offers.draft.preview': (c) => c.offers.draft.preview({ applicationId: ID, proposal }),
  'offers.draft.save': (c) => c.offers.draft.save({ applicationId: ID, proposal }),
  'offers.draft.submit': (c) => c.offers.draft.submit({ applicationId: ID }),
  'offers.appointment.issue': (c) => c.offers.appointment.issue({ applicationId: ID }),
  'offers.appointment.list': (c) => c.offers.appointment.list({ offerId: ID }),
  'offers.appointment.link': (c) => c.offers.appointment.link({ id: ID }),
  'offers.settings.get': (c) => c.offers.settings.get(),
  'offers.settings.update': (c) =>
    c.offers.settings.update({ validityDays: 7, reminderDays: [3, 1] }),
  'offers.candidate.list': (c) => c.offers.candidate.list(),
  'offers.candidate.get': (c) => c.offers.candidate.get({ offerId: ID }),
  'offers.candidate.letter': (c) => c.offers.candidate.letter({ offerId: ID }),
  'offers.candidate.bySigningRequest': (c) =>
    c.offers.candidate.bySigningRequest({ requestId: ID }),
  'offers.candidate.accept': (c) =>
    c.offers.candidate.accept({
      offerId: ID,
      method: 'typed',
      typedName: 'Nobody Demo',
      consentAccepted: true,
    }),
  'offers.candidate.decline': (c) =>
    c.offers.candidate.decline({ offerId: ID, reason: 'Not for me, thanks.' }),
  'offers.candidate.requestRevision': (c) =>
    c.offers.candidate.requestRevision({ offerId: ID, note: 'A later joining date, please.' }),
  'offers.list': (c) => c.offers.list({}),
  'offers.forApplication': (c) => c.offers.forApplication({ applicationId: ID }),
  'offers.byId': (c) => c.offers.byId({ offerId: ID }),
  'offers.states': (c) => c.offers.states({ applicationIds: [ID] }),
  'offers.reveal': (c) => c.offers.reveal({ offerId: ID, reason: 'Checking the figure.' }),
  'offers.takeBack': (c) => c.offers.takeBack({ offerId: ID }),
  'offers.send': (c) => c.offers.send({ offerId: ID }),
  'offers.shareLink': (c) => c.offers.shareLink({ offerId: ID }),
  'offers.letterLink': (c) => c.offers.letterLink({ offerId: ID }),
  'offers.requeueLetter': (c) => c.offers.requeueLetter({ offerId: ID }),
  'offers.withdraw': (c) =>
    c.offers.withdraw({ offerId: ID, reason: 'The seat was frozen for now.' }),
  'offers.extend': (c) =>
    c.offers.extend({ offerId: ID, validUntil: DATE, reason: 'Waiting for a relieving letter.' }),
  'offers.wording.load': (c) => c.offers.wording.load({ applicationId: ID }),
  'offers.wording.save': (c) =>
    c.offers.wording.save({ applicationId: ID, wording: { blocks: [] } }),
  'offers.wording.reset': (c) => c.offers.wording.reset({ applicationId: ID }),
  'offers.wording.review': (c) => c.offers.wording.review({ offerId: ID }),
  'offers.wording.figuresRead': (c) => c.offers.wording.figuresRead({ offerId: ID, versionNo: 1 }),
};

const candidatePaths = Object.keys(calls).filter((p) => p.startsWith('offers.candidate.'));
/** Answers a caller with no permission with an empty result rather than a refusal: it only reports offer states the caller may see. */
const answersEmpty = ['offers.states'];

describe.skipIf(!gate.available)('offers router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedRecruitmentForTest(t);
    await seedCompensationForTest(t);
    await seedOffersForTest(t);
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
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('offers.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
    }
  });

  it('refuses staff without offer permissions on every staff procedure (forbidden or not found, never data)', async () => {
    for (const who of ['employee', 'interviewer']) {
      const caller = as(who);
      for (const path of paths().filter((p) => !candidatePaths.includes(p))) {
        const result = await code(calls[path]!(caller));
        if (answersEmpty.includes(path)) {
          expect(result, `${who} ${path}`).toBe('OK');
          continue;
        }
        expect(['FORBIDDEN', 'NOT_FOUND'], `${who} ${path}: ${result}`).toContain(result);
      }
      expect(await as(who).offers.states({ applicationIds: [ID] })).toEqual({});
    }
  });

  it('refuses candidates on every staff procedure, and staff on every candidate one', async () => {
    const candidate = as('candidate');
    for (const path of paths().filter((p) => !candidatePaths.includes(p))) {
      const result = await code(calls[path]!(candidate));
      if (answersEmpty.includes(path)) continue;
      expect(['FORBIDDEN', 'NOT_FOUND'], `${path}: ${result}`).toContain(result);
    }
    for (const path of candidatePaths) {
      expect(await code(calls[path]!(as('hradmin'))), path).toBe('FORBIDDEN');
    }
    // A candidate with no offer sees an empty list and "not found" for any offer.
    expect(await candidate.offers.candidate.list()).toEqual([]);
    expect(await code(calls['offers.candidate.get']!(candidate))).toBe('NOT_FOUND');
    expect(await code(calls['offers.candidate.accept']!(candidate))).toBe('NOT_FOUND');
  });

  it('lets HR use the read procedures, and keeps the settings and the reveal for those who hold them', async () => {
    const hr = as('hradmin');
    expect(await hr.offers.list({})).toEqual([]);
    expect((await hr.offers.settings.get())?.validityDays).toBeGreaterThan(0);
    // The HR executive builds offers but neither changes the settings nor reveals pay.
    const exec = as('hrexec');
    expect(await code(exec.offers.list({}))).toBe('OK');
    expect(await code(exec.offers.settings.update({ validityDays: 5, reminderDays: [1] }))).toBe(
      'FORBIDDEN',
    );
    expect(await code(exec.offers.reveal({ offerId: ID, reason: 'Checking the figure.' }))).toBe(
      'NOT_FOUND',
    );
  });
});
