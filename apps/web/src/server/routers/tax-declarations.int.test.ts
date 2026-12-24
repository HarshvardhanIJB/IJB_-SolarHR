import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  addEmployeeLogin,
  createPayrollTeam,
  grantRole,
  seedLoansForTest,
  type PayrollTeam,
} from '@solarhr/module-loans/testing';
import { seedTaxDeclarations } from '@solarhr/module-tax-declarations/seed';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const YEAR = '2026-27';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'taxDeclarations.mine': (c) => c.taxDeclarations.mine(),
  'taxDeclarations.saveDraft': (c) =>
    c.taxDeclarations.saveDraft({ taxYear: YEAR, regime: null, data: { claims: {} } }),
  'taxDeclarations.submit': (c) => c.taxDeclarations.submit({ taxYear: YEAR }),
  'taxDeclarations.compare': (c) => c.taxDeclarations.compare({ taxYear: YEAR }),
  'taxDeclarations.requestUpload': (c) =>
    c.taxDeclarations.requestUpload({
      taxYear: YEAR,
      itemKey: 'investments',
      fileName: 'receipt.pdf',
      mediaType: 'application/pdf',
      sizeBytes: 100,
    }),
  'taxDeclarations.completeUpload': (c) =>
    c.taxDeclarations.completeUpload({ taxYear: YEAR, itemKey: 'investments', intentId: ID }),
  'taxDeclarations.withdrawProof': (c) => c.taxDeclarations.withdrawProof({ proofId: ID }),
  'taxDeclarations.openProof': (c) => c.taxDeclarations.openProof({ proofId: ID }),
  'taxDeclarations.home': (c) => c.taxDeclarations.home(),
  'taxDeclarations.queue': (c) => c.taxDeclarations.queue(),
  'taxDeclarations.record': (c) => c.taxDeclarations.record({ personId: ID }),
  'taxDeclarations.decide': (c) =>
    c.taxDeclarations.decide({
      personId: ID,
      taxYear: YEAR,
      versionNo: 1,
      itemKey: 'investments',
      proofIds: [ID],
      outcome: 'rejected',
      reason: 'Router test reason.',
    }),
  'taxDeclarations.requestReopen': (c) =>
    c.taxDeclarations.requestReopen({ personId: ID, taxYear: YEAR, reason: 'Router test.' }),
  'taxDeclarations.windows': (c) => c.taxDeclarations.windows(),
  'taxDeclarations.proposeWindow': (c) =>
    c.taxDeclarations.proposeWindow({
      taxYear: YEAR,
      declareOpens: '2026-04-01',
      declareCloses: '2026-04-30',
      proofOpens: '2026-04-01',
      proofCloses: '2027-01-31',
      verifiedOnlyFrom: '2027-01',
    }),
  'taxDeclarations.saveJoinerDays': (c) => c.taxDeclarations.saveJoinerDays({ joinerDays: 30 }),
};

// Everyone who works declares their own.
const own = [
  'mine',
  'saveDraft',
  'submit',
  'compare',
  'requestUpload',
  'completeUpload',
  'withdrawProof',
  'openProof',
  'home',
].map((name) => `taxDeclarations.${name}`);
const verify = [
  'queue',
  'record',
  'decide',
  'requestReopen',
  'proposeWindow',
  'saveJoinerDays',
].map((name) => `taxDeclarations.${name}`);

/** Who may call what: the others are FORBIDDEN. A login with no person record is "not found". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  director: [],
  hrexec: [],
  hradmin: ['taxDeclarations.windows'],
  payroll: [...verify, 'taxDeclarations.windows'],
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('tax declarations router permissions (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let ashaUser: string;
  let balaUser: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedLoansForTest(t);
    await seedTaxDeclarations(t.client.db, t.orgId);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'hrexec', 'hr_executive');
    await grantRole(t, 'payroll', 'payroll');
    await grantRole(t, 'hradmin', 'hr_admin');
    await grantRole(t, 'director', 'director');
    team = await createPayrollTeam(t, { prefix: 'TXR', joinerStart: '2026-08-10' });
    ashaUser = (
      await addEmployeeLogin(t, { name: 'Asha Pillai Demo-Tax', personId: team.fx.persons.asha })
    ).userId!;
    balaUser = (
      await addEmployeeLogin(t, { name: 'Bala Menon Demo-Tax', personId: team.fx.persons.bala })
    ).userId!;
  }, 300_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const asUser = (userId: string) =>
    createCaller(contextFor({ userId, orgId: t.orgId, userType: 'staff', twoFactorEnabled: true }));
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('taxDeclarations.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers and candidates on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths()) {
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
      expect(await code(calls[path]!(as('candidate'))), path).toBe('FORBIDDEN');
    }
  });

  for (const who of Object.keys(MAY)) {
    it(`lets ${who} call what the role allows and nothing else`, async () => {
      const caller = as(who);
      const wrong: string[] = [];
      for (const path of paths()) {
        const result = await code(calls[path]!(caller));
        const allowed = own.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }

  it('takes no amount as a number or a fraction, and no other person’s id on the own screens', async () => {
    const asha = asUser(ashaUser);
    for (const amount of ['12.5', '-5', '1e3'])
      expect(
        await code(
          asha.taxDeclarations.saveDraft({
            taxYear: YEAR,
            regime: 'old',
            data: { claims: { investments: amount } },
          }),
        ),
        amount,
      ).toBe('BAD_REQUEST');
    // The own screens answer for the caller only, whatever else is passed.
    const bala = await asUser(balaUser).taxDeclarations.mine();
    expect(bala?.inForce ?? null).toBeNull();
  });
});
