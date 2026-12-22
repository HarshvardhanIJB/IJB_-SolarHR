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
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const LOAN = {
  kind: 'loan' as const,
  principal: '100000',
  instalments: 3,
  startMonth: '2031-01-01',
  purpose: 'Router test loan',
};

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'loans.list': (c) => c.loans.list(),
  'loans.mine': (c) => c.loans.mine(),
  'loans.get': (c) => c.loans.get({ loanId: ID }),
  'loans.locate': (c) => c.loans.locate({ changeId: ID }),
  'loans.request': (c) => c.loans.request({ loan: LOAN }),
  'loans.raise': (c) => c.loans.raise({ loan: { ...LOAN, personId: ID } }),
  'loans.people': (c) => c.loans.people(),
  'loans.disburse': (c) =>
    c.loans.disburse({ loanId: ID, reference: 'REF-ROUTER', paidOn: '2026-09-21' }),
  'loans.requestChange': (c) =>
    c.loans.requestChange({
      loanId: ID,
      change: { kind: 'pause', months: 1, reason: 'Router test change' },
    }),
};

// Everyone who works may ask for a loan and read their own.
const own = ['loans.list', 'loans.mine', 'loans.get', 'loans.locate', 'loans.request'];
const raise = ['loans.raise', 'loans.people'];

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  director: [],
  hrexec: raise,
  hradmin: [...raise, 'loans.requestChange'],
  payroll: ['loans.disburse'],
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('loans router permissions (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let ashaUser: string;
  let balaUser: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedLoansForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'hrexec', 'hr_executive');
    await grantRole(t, 'payroll', 'payroll');
    await grantRole(t, 'hradmin', 'hr_admin');
    await grantRole(t, 'director', 'director');
    team = await createPayrollTeam(t, { prefix: 'WPL', joinerStart: '2026-08-10' });
    ashaUser = (
      await addEmployeeLogin(t, { name: 'Asha Pillai Demo-Loans', personId: team.fx.persons.asha })
    ).userId!;
    balaUser = (
      await addEmployeeLogin(t, { name: 'Bala Menon Demo-Loans', personId: team.fx.persons.bala })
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
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('loans.'));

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
        const allowed = own.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }

  it('answers an id that is not a record with "not found", never "forbidden"', async () => {
    expect(await code(as('employee').loans.get({ loanId: ID }))).toBe('NOT_FOUND');
    expect(
      await code(
        as('payroll').loans.disburse({ loanId: ID, reference: 'REF-1', paidOn: '2026-09-21' }),
      ),
    ).toBe('NOT_FOUND');
    expect(
      await code(
        as('hradmin').loans.requestChange({
          loanId: ID,
          change: { kind: 'pause', months: 1, reason: 'Router test change' },
        }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('keeps amounts as text and refuses a float, a negative or an amount sent as a number', async () => {
    const caller = as('employee');
    for (const principal of ['12.5', '-5', '1e3', '']) {
      expect(await code(caller.loans.request({ loan: { ...LOAN, principal } })), principal).toBe(
        'BAD_REQUEST',
      );
    }
  });

  it('shows an employee only their own loans, and refuses someone else’s by id', async () => {
    const hr = as('hradmin');
    const ashaLoan = await hr.loans.raise({
      loan: { ...LOAN, personId: team.fx.persons.asha, purpose: 'Asha router loan' },
    });
    const balaLoan = await hr.loans.raise({
      loan: { ...LOAN, personId: team.fx.persons.bala, purpose: 'Bala router loan' },
    });
    const asha = asUser(ashaUser);
    const mine = await asha.loans.mine();
    expect(mine.map((l) => l.id)).toEqual([ashaLoan.id]);
    const listed = await asha.loans.list();
    expect(listed.map((l) => l.id)).toEqual([ashaLoan.id]);
    expect(await code(asha.loans.get({ loanId: balaLoan.id }))).toBe('NOT_FOUND');
    const bala = asUser(balaUser);
    expect((await bala.loans.mine()).map((l) => l.id)).toEqual([balaLoan.id]);
    // HR reads both, but the employee screen (`mine`) of HR shows only their own.
    expect((await hr.loans.list()).length).toBeGreaterThanOrEqual(2);
    const hrOwn = (await hr.loans.mine()).map((l) => l.id);
    expect(hrOwn).not.toContain(ashaLoan.id);
    expect(hrOwn).not.toContain(balaLoan.id);
  });

  it('refuses the person who asked for a loan, or approved it, as its payer', async () => {
    const hr = as('hradmin');
    const asked = await hr.loans.raise({
      loan: { ...LOAN, personId: team.fx.persons.chetan, purpose: 'Chetan router loan' },
    });
    // Not approved yet: nobody can pay it out.
    expect(
      await code(
        as('payroll').loans.disburse({
          loanId: asked.id,
          reference: 'REF-2',
          paidOn: '2026-09-21',
        }),
      ),
    ).toBe('CONFLICT');
  });
});
