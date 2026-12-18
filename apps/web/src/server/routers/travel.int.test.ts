import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantRole, seedTravelForTest } from '@solarhr/module-travel/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';
const TRIP = {
  purpose: 'Router test trip',
  visitKind: 'site' as const,
  legs: [
    {
      fromCity: 'Pune',
      toCity: 'Jaipur',
      departOn: '2031-10-05',
      mode: 'train' as const,
      travelClass: 'sleeper',
      isReturn: false,
      fareEstimatePaise: '180000',
      hotelPerNightPaise: '190000',
    },
    {
      fromCity: 'Jaipur',
      toCity: 'Pune',
      departOn: '2031-10-08',
      mode: 'train' as const,
      travelClass: 'sleeper',
      isReturn: true,
      fareEstimatePaise: '180000',
      hotelPerNightPaise: '0',
    },
  ],
  advanceRequestedPaise: '0',
};
const BILL = {
  billDate: '2026-09-21',
  categoryCode: 'FARE',
  vendor: 'Demo Railways',
  description: 'Fare to the site',
  amountPaise: '120000',
};
const FACTS = { kind: 'other' as const };
const PAYMENT = {
  amountPaise: '100',
  paidOn: '2026-09-21',
  mode: 'upi' as const,
  reference: 'REF-ROUTER',
};

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'travel.trips.today': (c) => c.travel.trips.today(),
  'travel.trips.mine': (c) => c.travel.trips.mine(),
  'travel.trips.list': (c) => c.travel.trips.list(),
  'travel.trips.get': (c) => c.travel.trips.get({ id: ID }),
  'travel.trips.entitlement': (c) => c.travel.trips.entitlement(),
  'travel.trips.preview': (c) => c.travel.trips.preview(TRIP),
  'travel.trips.save': (c) => c.travel.trips.save({ trip: TRIP }),
  'travel.trips.submit': (c) => c.travel.trips.submit({ id: ID }),
  'travel.trips.cancel': (c) => c.travel.trips.cancel({ id: ID, reason: 'Router test' }),
  'travel.trips.travelled': (c) =>
    c.travel.trips.travelled({ id: ID, startOn: '2026-09-20', returnOn: '2026-09-21' }),
  'travel.advance.record': (c) => c.travel.advance.record({ tripId: ID, payment: PAYMENT }),
  'travel.behalf.cancel': (c) => c.travel.behalf.cancel({ tripId: ID, reason: 'Router test' }),
  'travel.behalf.handIn': (c) => c.travel.behalf.handIn({ tripId: ID, reason: 'Router test' }),
  'travel.behalf.travelled': (c) =>
    c.travel.behalf.travelled({
      tripId: ID,
      startOn: '2026-09-20',
      returnOn: '2026-09-21',
      reason: 'Router test',
    }),
  'travel.settlement.start': (c) => c.travel.settlement.start({ tripId: ID }),
  'travel.settlement.addBill': (c) =>
    c.travel.settlement.addBill({ tripId: ID, bill: BILL, facts: FACTS }),
  'travel.settlement.updateBill': (c) =>
    c.travel.settlement.updateBill({ tripId: ID, billId: ID, bill: BILL, facts: FACTS }),
  'travel.settlement.removeBill': (c) => c.travel.settlement.removeBill({ tripId: ID, billId: ID }),
  'travel.settlement.submit': (c) => c.travel.settlement.submit({ tripId: ID }),
  'travel.settlement.confirm': (c) => c.travel.settlement.confirm({ tripId: ID }),
  'travel.settlement.pay': (c) =>
    c.travel.settlement.pay({ tripId: ID, kind: 'balance', payment: PAYMENT }),
  'travel.settlement.recovery': (c) =>
    c.travel.settlement.recovery({ tripId: ID, route: 'repayment' }),
};

/** Everyone who works travels on their own account and reads what they may. */
const record = [
  'travel.advance.record',
  'travel.behalf.cancel',
  'travel.behalf.handIn',
  'travel.behalf.travelled',
  'travel.settlement.confirm',
  'travel.settlement.pay',
  'travel.settlement.recovery',
];
const own = Object.keys(calls).filter((path) => !record.includes(path));

/** Who may call what beyond the own procedures: the others are FORBIDDEN. An id that is not a record is "not found", never "forbidden". */
const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  hrexec: [],
  hradmin: [],
  director: [],
  // Finance records advances, confirms settlements and records what is paid or given back.
  payroll: record,
  admin: Object.keys(calls),
};

describe.skipIf(!gate.available)('travel router permissions (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedTravelForTest(t);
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
  const paths = () => Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('travel.'));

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
    const caller = as('employee');
    expect(await code(caller.travel.trips.get({ id: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.travel.trips.submit({ id: ID }))).toBe('NOT_FOUND');
  });

  it('keeps amounts as text and refuses a float, a negative or a number sent as a number', async () => {
    const caller = as('employee');
    for (const amount of ['12.5', '-5', '1e3', '']) {
      expect(
        await code(
          caller.travel.trips.save({
            trip: { ...TRIP, advanceRequestedPaise: amount },
          }),
        ),
        amount,
      ).toBe('BAD_REQUEST');
    }
  });
});
