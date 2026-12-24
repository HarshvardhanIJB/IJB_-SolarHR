import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests, locations, orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { personOf, seedPettyCashForTest, someCategory } from '@solarhr/module-petty-cash/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const DRAFT = {
  floatId: ID,
  type: 'payment' as const,
  txnDate: '2026-06-01',
  party: 'Demo Hardware',
  purpose: 'Router test',
  categoryCode: 'OFFICE',
  amountPaise: '12000',
};
const RANGE = { from: '2026-04-01', to: '2027-03-31' };

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'pettyCash.home.waiting': (c) => c.pettyCash.home.waiting(),
  'pettyCash.floats.list': (c) => c.pettyCash.floats.list(),
  'pettyCash.floats.get': (c) => c.pettyCash.floats.get({ id: ID }),
  'pettyCash.floats.options': (c) => c.pettyCash.floats.options(),
  'pettyCash.floats.propose': (c) =>
    c.pettyCash.floats.propose({
      code: 'RT1',
      name: 'Router test',
      legalEntityId: ID,
      locationId: ID,
      custodianPersonId: ID,
      limitPaise: '100000',
      openingPaise: '50000',
    }),
  'pettyCash.floats.proposeLimit': (c) =>
    c.pettyCash.floats.proposeLimit({ floatId: ID, limitPaise: '1', reason: 'Router test' }),
  'pettyCash.floats.proposeTopUp': (c) =>
    c.pettyCash.floats.proposeTopUp({ floatId: ID, amountPaise: '1', reason: 'Router test' }),
  'pettyCash.floats.receive': (c) => c.pettyCash.floats.receive({ changeId: ID }),
  'pettyCash.floats.callOff': (c) =>
    c.pettyCash.floats.callOff({ floatId: ID, changeId: ID, reason: 'Router test' }),
  'pettyCash.changes.get': (c) => c.pettyCash.changes.get({ id: ID }),
  'pettyCash.handovers.start': (c) =>
    c.pettyCash.handovers.start({ floatId: ID, incomingPersonId: ID, denominations: {} }),
  'pettyCash.handovers.sign': (c) => c.pettyCash.handovers.sign({ changeId: ID }),
  'pettyCash.handovers.cancel': (c) => c.pettyCash.handovers.cancel({ changeId: ID }),
  'pettyCash.vouchers.formOptions': (c) => c.pettyCash.vouchers.formOptions({ floatId: ID }),
  'pettyCash.vouchers.draft': (c) => c.pettyCash.vouchers.draft({ id: ID }),
  'pettyCash.vouchers.save': (c) => c.pettyCash.vouchers.save(DRAFT),
  'pettyCash.vouchers.discard': (c) => c.pettyCash.vouchers.discard({ draftId: ID }),
  'pettyCash.vouchers.post': (c) => c.pettyCash.vouchers.post({ draftId: ID }),
  'pettyCash.vouchers.cashCheck': (c) =>
    c.pettyCash.vouchers.cashCheck({
      floatId: ID,
      party: 'Demo Hardware',
      date: '2026-06-01',
      amountPaise: '1',
    }),
  'pettyCash.vouchers.requestUpload': (c) =>
    c.pettyCash.vouchers.requestUpload({
      draftId: ID,
      fileName: 'bill.png',
      mediaType: 'image/png',
      sizeBytes: 100,
    }),
  'pettyCash.vouchers.completeUpload': (c) =>
    c.pettyCash.vouchers.completeUpload({ draftId: ID, intentId: ID }),
  'pettyCash.vouchers.download': (c) => c.pettyCash.vouchers.download({ voucherId: ID }),
  'pettyCash.vouchers.register': (c) => c.pettyCash.vouchers.register(RANGE),
  'pettyCash.vouchers.get': (c) => c.pettyCash.vouchers.get({ id: ID }),
  'pettyCash.vouchers.cancel': (c) =>
    c.pettyCash.vouchers.cancel({ voucherId: ID, reason: 'Router test' }),
  'pettyCash.vouchers.today': (c) => c.pettyCash.vouchers.today(),
  'pettyCash.days.get': (c) => c.pettyCash.days.get({ id: ID }),
  'pettyCash.days.close': (c) =>
    c.pettyCash.days.close({ floatId: ID, day: '2026-06-01', denominations: {} }),
  'pettyCash.replenishments.get': (c) => c.pettyCash.replenishments.get({ id: ID }),
  'pettyCash.replenishments.request': (c) => c.pettyCash.replenishments.request({ floatId: ID }),
  'pettyCash.replenishments.receive': (c) => c.pettyCash.replenishments.receive({ id: ID }),
  'pettyCash.settings.get': (c) => c.pettyCash.settings.get(),
  'pettyCash.settings.propose': (c) =>
    c.pettyCash.settings.propose({
      voucherLimitPaise: '100000',
      varianceReviewPaise: '100',
      duplicateNeedsApproval: true,
      backdateLimitDays: 30,
      reason: 'Router test',
    }),
  'pettyCash.export.register': (c) => c.pettyCash.export.register(RANGE),
  'pettyCash.export.cashBook': (c) => c.pettyCash.export.cashBook({ ...RANGE, floatId: ID }),
};

/** Accounts alone: proposing a float, its limit, a top-up or the limits; and the open form's lists. */
const ACCOUNTS_ONLY = [
  'pettyCash.floats.options',
  'pettyCash.floats.propose',
  'pettyCash.floats.proposeLimit',
  'pettyCash.floats.proposeTopUp',
  'pettyCash.floats.callOff',
  'pettyCash.settings.propose',
];

/** Every staff login may be a custodian, so the rest answer them and scope decides what they see. */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  hrexec: [],
  hradmin: [],
  director: [],
  payroll: ACCOUNTS_ONLY,
  admin: ACCOUNTS_ONLY,
};

describe.skipIf(!gate.available)('petty cash router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedPettyCashForTest(t);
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
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('pettyCash.'));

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
        const allowed = !ACCOUNTS_ONLY.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    });
  }

  it('shows a float to its custodian, accounts and the director, and to nobody else', async () => {
    const [location] = await t.client.db
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, t.orgId), eq(locations.legalEntityId, t.id('entity:DHE'))))
      .limit(1);
    const { floatId, changeId } = await as('payroll').pettyCash.floats.propose({
      code: 'RT2',
      name: 'Router test office',
      legalEntityId: t.id('entity:DHE'),
      locationId: location!.id,
      custodianPersonId: await personOf(t, 'employee'),
      limitPaise: '1000000',
      openingPaise: '500000',
    });
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, changeId))
      .orderBy(desc(approvalRequests.createdAt));
    // The custodian cannot approve their own float, through the approvals API either.
    expect(await code(as('employee').approvals.request.approve({ id: request!.id }))).toBe(
      'FORBIDDEN',
    );
    await as('director').approvals.request.approve({ id: request!.id });
    await as('employee').pettyCash.floats.receive({ changeId });

    for (const who of ['employee', 'payroll', 'director', 'admin']) {
      const detail = await as(who).pettyCash.floats.get({ id: floatId });
      expect(detail.float.balancePaise, who).toBe('500000');
    }
    for (const who of ['interviewer', 'hradmin', 'manager']) {
      expect(await code(as(who).pettyCash.floats.get({ id: floatId })), who).toBe('NOT_FOUND');
      expect((await as(who).pettyCash.floats.list()).floats, who).toEqual([]);
      expect(await as(who).pettyCash.vouchers.register(RANGE), who).toEqual([]);
    }
    // Reading every float is not downloading it: the director's export grant covers their own.
    expect(await code(as('director').pettyCash.export.cashBook({ ...RANGE, floatId }))).toBe(
      'FORBIDDEN',
    );
    expect((await as('director').pettyCash.export.register(RANGE)).rows).toBe(0);
    expect((await as('payroll').pettyCash.export.register(RANGE)).rows).toBe(1);
    expect((await as('employee').pettyCash.export.register(RANGE)).rows).toBe(1);

    // Only the custodian writes a voucher, even where others may read the float.
    const draft = { ...DRAFT, floatId, categoryCode: await someCategory(t) };
    const today = (await as('employee').pettyCash.vouchers.today()).today;
    for (const who of ['payroll', 'director', 'admin']) {
      expect(await code(as(who).pettyCash.vouchers.save({ ...draft, txnDate: today })), who).toBe(
        'FORBIDDEN',
      );
    }
    expect(await code(as('employee').pettyCash.vouchers.save({ ...draft, txnDate: today }))).toBe(
      'OK',
    );
  });

  it('keeps amounts as text and refuses a float, a negative or an exponent', async () => {
    const caller = as('employee');
    for (const amount of ['12.5', '-5', '1e3', '']) {
      expect(
        await code(caller.pettyCash.vouchers.save({ ...DRAFT, amountPaise: amount })),
        amount,
      ).toBe('BAD_REQUEST');
    }
  });
});
