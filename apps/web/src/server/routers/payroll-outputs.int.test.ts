import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole } from '@solarhr/module-payroll-run/testing';
import { seedPayrollOutputsForTest } from '@solarhr/module-payroll-outputs/testing';
import { DEMO_DELIMITED_LAYOUT } from '@solarhr/module-payroll-outputs';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'payrollOutputs.today': (c) => c.payrollOutputs.today(),
  'payrollOutputs.outputs.status': (c) => c.payrollOutputs.outputs.status({ runId: ID }),
  'payrollOutputs.slips.mine': (c) => c.payrollOutputs.slips.mine(),
  'payrollOutputs.slips.open': (c) => c.payrollOutputs.slips.open({ slipId: ID }),
  'payrollOutputs.slips.download': (c) => c.payrollOutputs.slips.download({ slipId: ID }),
  'payrollOutputs.slips.fullCopy': (c) => c.payrollOutputs.slips.fullCopy({ slipId: ID }),
  'payrollOutputs.slips.forRun': (c) => c.payrollOutputs.slips.forRun({ runId: ID }),
  'payrollOutputs.slips.regenerate': (c) => c.payrollOutputs.slips.regenerate({ slipId: ID }),
  'payrollOutputs.register.get': (c) => c.payrollOutputs.register.get({ runId: ID }),
  'payrollOutputs.register.export': (c) =>
    c.payrollOutputs.register.export({ runId: ID, format: 'xlsx' }),
  'payrollOutputs.register.reprint': (c) => c.payrollOutputs.register.reprint({ runId: ID }),
  'payrollOutputs.layouts.list': (c) => c.payrollOutputs.layouts.list(),
  'payrollOutputs.layouts.save': (c) =>
    c.payrollOutputs.layouts.save({
      key: 'router_test',
      name: 'Router test layout',
      definition: DEMO_DELIMITED_LAYOUT,
    }),
  'payrollOutputs.bank.accounts': (c) =>
    c.payrollOutputs.bank.accounts({ runId: ID, onDate: '2026-08-31' }),
  'payrollOutputs.bank.files': (c) => c.payrollOutputs.bank.files({ runId: ID }),
  'payrollOutputs.bank.generate': (c) =>
    c.payrollOutputs.bank.generate({
      runId: ID,
      layoutId: ID,
      debitAccountId: ID,
      valueDate: '2026-08-31',
    }),
  'payrollOutputs.bank.locate': (c) => c.payrollOutputs.bank.locate({ fileId: ID }),
  'payrollOutputs.bank.release': (c) => c.payrollOutputs.bank.release({ fileId: ID }),
  'payrollOutputs.bank.reject': (c) =>
    c.payrollOutputs.bank.reject({ fileId: ID, comment: 'Router test' }),
  'payrollOutputs.bank.download': (c) => c.payrollOutputs.bank.download({ fileId: ID }),
  'payrollOutputs.payments.list': (c) => c.payrollOutputs.payments.list({ runId: ID }),
  'payrollOutputs.payments.settlement': (c) => c.payrollOutputs.payments.settlement({ runId: ID }),
  'payrollOutputs.payments.record': (c) =>
    c.payrollOutputs.payments.record({ paymentId: ID, status: 'paid', date: '2026-08-31' }),
  'payrollOutputs.payments.importResponse': (c) =>
    c.payrollOutputs.payments.importResponse({ runId: ID, layoutId: ID, text: 'x', commit: false }),
  'payrollOutputs.payments.recordRunPaid': (c) =>
    c.payrollOutputs.payments.recordRunPaid({ runId: ID }),
  'payrollOutputs.journal.get': (c) => c.payrollOutputs.journal.get({ runId: ID }),
  'payrollOutputs.journal.export': (c) =>
    c.payrollOutputs.journal.export({ runId: ID, format: 'xlsx' }),
  'payrollOutputs.journal.payments': (c) => c.payrollOutputs.journal.payments({ runId: ID }),
  'payrollOutputs.journal.exportPayments': (c) =>
    c.payrollOutputs.journal.exportPayments({ runId: ID, format: 'tally' }),
  'payrollOutputs.journal.exportSettlement': (c) =>
    c.payrollOutputs.journal.exportSettlement({ runId: ID, settlementId: ID, format: 'csv' }),
  'payrollOutputs.journal.history': (c) => c.payrollOutputs.journal.history({ runId: ID }),
  'payrollOutputs.journal.download': (c) =>
    c.payrollOutputs.journal.download({ runId: ID, fileId: ID }),
  'payrollOutputs.journal.settings': (c) => c.payrollOutputs.journal.settings(),
  'payrollOutputs.journal.saveSettings': (c) =>
    c.payrollOutputs.journal.saveSettings({
      tallyCompany: null,
      costBasis: 'as_mapped',
      settlementPosting: 'with_run',
    }),
  'payrollOutputs.mapping.releaseAccess': (c) => c.payrollOutputs.mapping.releaseAccess(),
  'payrollOutputs.mapping.list': (c) => c.payrollOutputs.mapping.list(),
  'payrollOutputs.mapping.needs': (c) => c.payrollOutputs.mapping.needs({ runId: ID }),
  'payrollOutputs.mapping.bankNeeds': (c) => c.payrollOutputs.mapping.bankNeeds({ runId: ID }),
  'payrollOutputs.mapping.save': (c) =>
    c.payrollOutputs.mapping.save({
      key: 'tds',
      ledger: 'TDS payable',
      splitDepartment: false,
      splitCostCentre: false,
      effectiveFrom: '2031-01-01',
    }),
  'payrollOutputs.cost.report': (c) =>
    c.payrollOutputs.cost.report({ dimension: 'department', runId: ID }),
  'payrollOutputs.cost.export': (c) =>
    c.payrollOutputs.cost.export({ dimension: 'department', runId: ID }),
  'payrollOutputs.cost.settings': (c) => c.payrollOutputs.cost.settings(),
  'payrollOutputs.cost.saveSettings': (c) =>
    c.payrollOutputs.cost.saveSettings({ costMinGroup: 3 }),
};

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [
    'payrollOutputs.slips.mine',
    'payrollOutputs.slips.open',
    'payrollOutputs.slips.download',
    'payrollOutputs.slips.fullCopy',
  ],
  hrexec: [
    'payrollOutputs.today',
    'payrollOutputs.outputs.status',
    'payrollOutputs.slips.open',
    'payrollOutputs.slips.download',
    'payrollOutputs.slips.fullCopy',
    'payrollOutputs.slips.forRun',
  ],
  payroll: Object.keys(calls).filter(
    (p) => !p.startsWith('payrollOutputs.cost.') || p === 'payrollOutputs.cost.saveSettings',
  ),
  hradmin: [
    'payrollOutputs.today',
    'payrollOutputs.outputs.status',
    'payrollOutputs.slips.open',
    'payrollOutputs.slips.download',
    'payrollOutputs.slips.fullCopy',
    'payrollOutputs.slips.forRun',
    'payrollOutputs.register.get',
    'payrollOutputs.register.export',
    'payrollOutputs.register.reprint',
    'payrollOutputs.layouts.list',
    'payrollOutputs.bank.accounts',
    'payrollOutputs.bank.files',
    'payrollOutputs.bank.locate',
    'payrollOutputs.bank.release',
    'payrollOutputs.bank.reject',
    'payrollOutputs.payments.list',
    'payrollOutputs.payments.settlement',
    'payrollOutputs.journal.get',
    'payrollOutputs.journal.export',
    'payrollOutputs.journal.payments',
    'payrollOutputs.journal.exportPayments',
    'payrollOutputs.journal.exportSettlement',
    'payrollOutputs.journal.history',
    'payrollOutputs.journal.download',
    'payrollOutputs.journal.settings',
    'payrollOutputs.mapping.list',
    'payrollOutputs.cost.report',
    'payrollOutputs.cost.export',
    'payrollOutputs.cost.settings',
  ],
  director: [
    'payrollOutputs.today',
    'payrollOutputs.outputs.status',
    'payrollOutputs.register.get',
    'payrollOutputs.register.export',
    'payrollOutputs.register.reprint',
    'payrollOutputs.cost.report',
    'payrollOutputs.cost.export',
    'payrollOutputs.cost.settings',
  ],
};

/** Every staff login holds the employee role: their own payslips. */
const OWN = [
  'payrollOutputs.slips.mine',
  'payrollOutputs.slips.open',
  'payrollOutputs.slips.download',
  'payrollOutputs.slips.fullCopy',
];

describe.skipIf(!gate.available)('payroll outputs router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedPayrollOutputsForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'hrexec', 'hr_executive');
    await grantRole(t, 'payroll', 'payroll');
    await grantRole(t, 'hradmin', 'hr_admin');
    await grantRole(t, 'director', 'director');
  }, 240_000);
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('payrollOutputs.'));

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
        const allowed = OWN.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }

  it('lets an employee ask for their own slips and nobody else’s', async () => {
    expect(await as('employee').payrollOutputs.slips.mine()).toEqual([]);
    expect(await code(as('employee').payrollOutputs.slips.open({ slipId: ID }))).toBe('NOT_FOUND');
  });
});
