import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole, seedExpensesForTest } from '@solarhr/module-expenses/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const BILL = {
  billDate: '2026-09-21',
  categoryCode: 'LOCAL_TRAVEL',
  vendor: 'Demo Cabs',
  description: 'Cab to the site',
  amountPaise: '120000',
};

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'expenses.claims.today': (c) => c.expenses.claims.today(),
  'expenses.claims.mine': (c) => c.expenses.claims.mine(),
  'expenses.claims.list': (c) => c.expenses.claims.list(),
  'expenses.claims.get': (c) => c.expenses.claims.get({ id: ID }),
  'expenses.claims.create': (c) => c.expenses.claims.create({ purpose: 'Router test claim' }),
  'expenses.claims.update': (c) =>
    c.expenses.claims.update({ id: ID, purpose: 'Router test claim' }),
  'expenses.claims.check': (c) => c.expenses.claims.check({ id: ID }),
  'expenses.claims.submit': (c) => c.expenses.claims.submit({ id: ID }),
  'expenses.claims.withdraw': (c) => c.expenses.claims.withdraw({ id: ID }),
  'expenses.claims.limits': (c) =>
    c.expenses.claims.limits({ claimId: ID, categoryCode: 'LOCAL_TRAVEL', billDate: '2026-09-21' }),
  'expenses.claims.people': (c) => c.expenses.claims.people(),
  'expenses.bills.add': (c) => c.expenses.bills.add({ claimId: ID, bill: BILL }),
  'expenses.bills.update': (c) => c.expenses.bills.update({ billId: ID, bill: BILL }),
  'expenses.bills.remove': (c) => c.expenses.bills.remove({ billId: ID }),
  'expenses.bills.upload.request': (c) =>
    c.expenses.bills.upload.request({
      billId: ID,
      fileName: 'bill.png',
      mediaType: 'image/png',
      sizeBytes: 100,
    }),
  'expenses.bills.upload.complete': (c) =>
    c.expenses.bills.upload.complete({ billId: ID, intentId: ID }),
  'expenses.bills.download': (c) => c.expenses.bills.download({ billId: ID }),
  'expenses.bills.duplicateReason': (c) =>
    c.expenses.bills.duplicateReason({ billId: ID, reason: 'Router test' }),
  'expenses.photos.reading': (c) => c.expenses.photos.reading(),
  'expenses.photos.request': (c) =>
    c.expenses.photos.request({
      claimId: ID,
      fileName: 'bill.png',
      mediaType: 'image/png',
      sizeBytes: 100,
    }),
  'expenses.photos.complete': (c) =>
    c.expenses.photos.complete({
      claimId: ID,
      billId: ID,
      intentId: ID,
      position: { state: 'none', reason: 'refused' },
    }),
  'expenses.photos.pending': (c) => c.expenses.photos.pending({ claimId: ID }),
  'expenses.photos.stopReading': (c) => c.expenses.photos.stopReading({ captureId: ID }),
  'expenses.photos.discard': (c) => c.expenses.photos.discard({ captureId: ID }),
  'expenses.photos.download': (c) => c.expenses.photos.download({ captureId: ID }),
  'expenses.reader.settings': (c) => c.expenses.reader.settings(),
  'expenses.reader.askOn': (c) => c.expenses.reader.askOn(),
  'expenses.reader.off': (c) => c.expenses.reader.off(),
  'expenses.reader.retention': (c) => c.expenses.reader.retention({ days: null }),
  'expenses.verify.queue': (c) => c.expenses.verify.queue(),
  'expenses.verify.decide': (c) => c.expenses.verify.decide({ billId: ID, decision: 'accept' }),
  'expenses.verify.finish': (c) => c.expenses.verify.finish({ claimId: ID }),
  'expenses.verify.sendBack': (c) =>
    c.expenses.verify.sendBack({ claimId: ID, comment: 'Router test' }),
  'expenses.verify.reject': (c) =>
    c.expenses.verify.reject({ claimId: ID, comment: 'Router test' }),
  'expenses.pay.queue': (c) => c.expenses.pay.queue(),
  'expenses.pay.route': (c) => c.expenses.pay.route({ claimId: ID, route: 'salary' }),
  'expenses.pay.separate': (c) =>
    c.expenses.pay.separate({
      claimIds: [ID],
      paidOn: '2026-09-21',
      mode: 'upi',
      reference: 'REF-ROUTER',
    }),
  'expenses.pay.originals': (c) =>
    c.expenses.pay.originals({ claimId: ID, receivedOn: '2026-09-21' }),
  'expenses.voucher.status': (c) => c.expenses.voucher.status({ claimId: ID }),
  'expenses.voucher.request': (c) => c.expenses.voucher.request({ claimId: ID }),
  'expenses.voucher.download': (c) => c.expenses.voucher.download({ claimId: ID }),
  'expenses.spend.report': (c) => c.expenses.spend.report({ from: '2026-04-01', to: '2026-09-30' }),
  'expenses.tally.export': (c) =>
    c.expenses.tally.export({ from: '2026-04-01', to: '2026-09-30', legalEntityId: ID }),
  'expenses.settings.overview': (c) => c.expenses.settings.overview(),
  'expenses.settings.dimensions.list': (c) => c.expenses.settings.dimensions.list(),
  'expenses.settings.dimensions.save': (c) =>
    c.expenses.settings.dimensions.save({
      kind: 'category',
      code: 'ROUTERTEST',
      name: 'Router test',
      effectiveFrom: '2031-01-01',
    }),
  'expenses.settings.mappings.list': (c) => c.expenses.settings.mappings.list(),
  'expenses.settings.mappings.save': (c) =>
    c.expenses.settings.mappings.save({
      mappingKey: 'MEALS',
      ledger: 'Router test ledger',
      effectiveFrom: '2031-01-01',
    }),
};

const ownClaims = [
  'expenses.claims.today',
  'expenses.claims.mine',
  'expenses.claims.list',
  'expenses.claims.get',
  'expenses.claims.create',
  'expenses.claims.update',
  'expenses.claims.check',
  'expenses.claims.submit',
  'expenses.claims.withdraw',
  'expenses.claims.limits',
  'expenses.bills.add',
  'expenses.bills.update',
  'expenses.bills.remove',
  'expenses.bills.upload.request',
  'expenses.bills.upload.complete',
  'expenses.bills.download',
  'expenses.voucher.status',
  'expenses.voucher.request',
  'expenses.voucher.download',
  'expenses.settings.dimensions.list',
  'expenses.settings.mappings.list',
  'expenses.bills.duplicateReason',
  'expenses.photos.reading',
  'expenses.photos.request',
  'expenses.photos.complete',
  'expenses.photos.pending',
  'expenses.photos.stopReading',
  'expenses.photos.discard',
  'expenses.photos.download',
  'expenses.reader.settings',
];
const verify = [
  'expenses.verify.queue',
  'expenses.verify.decide',
  'expenses.verify.finish',
  'expenses.verify.sendBack',
  'expenses.verify.reject',
];
const pay = ['expenses.pay.queue', 'expenses.pay.route', 'expenses.pay.separate'];
const overview = ['expenses.settings.overview'];
const manage = ['expenses.settings.dimensions.save', 'expenses.settings.mappings.save'];
/** The switch for reading bill photos and how long their places are kept (row 41). */
const reader = ['expenses.reader.askOn', 'expenses.reader.off', 'expenses.reader.retention'];

/** Who may call what: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  // Everyone who works files their own claims and reads what they may.
  employee: [],
  interviewer: [],
  // A manager also raises an emergency claim for their team.
  manager: ['expenses.claims.people'],
  hrexec: [...verify, ...overview, 'expenses.claims.people'],
  hradmin: [
    ...verify,
    ...overview,
    ...manage,
    ...reader,
    'expenses.claims.people',
    'expenses.pay.originals',
    'expenses.spend.report',
  ],
  payroll: [
    ...verify,
    ...pay,
    ...overview,
    ...manage,
    'expenses.pay.originals',
    'expenses.spend.report',
    'expenses.tally.export',
  ],
  director: [...overview, 'expenses.spend.report'],
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('expenses router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedExpensesForTest(t);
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('expenses.'));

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
        const allowed = ownClaims.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }

  it('answers an id that is not a record with "not found", never "forbidden"', async () => {
    const caller = as('employee');
    expect(await code(caller.expenses.claims.get({ id: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.expenses.bills.download({ billId: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.expenses.voucher.status({ claimId: ID }))).toBe('NOT_FOUND');
  });

  it('keeps amounts as text and refuses a float, a negative or a number sent as a number', async () => {
    const caller = as('employee');
    for (const amount of ['12.5', '-5', '1e3', '']) {
      expect(
        await code(
          caller.expenses.bills.add({ claimId: ID, bill: { ...BILL, amountPaise: amount } }),
        ),
        amount,
      ).toBe('BAD_REQUEST');
    }
  });
});
