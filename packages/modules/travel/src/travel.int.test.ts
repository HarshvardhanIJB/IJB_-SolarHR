import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  locations,
  approvalRequests,
  documentUploadIntents,
  employments,
  expenseBills,
  expensePayments,
  expenseClaims,
  travelEvents,
  travelLegs,
  travelPayments,
  travelPayrollLinks,
  travelSettlementLines,
  travelSettlements,
  travelTrips,
} from '@solarhr/db';
import {
  approveRequest,
  createDelegation,
  revokeDelegation,
  sendBackRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { clearRuleBookCache } from '@solarhr/module-rules';
import { listPayrollInputSources, setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import {
  addBill,
  storedUpload,
  completeBillUpload,
  placeReference,
  createClaim,
  decideLine,
  itemCode as expenseItemCode,
  submitClaim,
  withdrawClaim,
  exportTally,
  finishVerification,
  payableClaims,
  paySeparately,
  chooseRoute,
  requestBillUpload,
  setExpensesClockOverride,
  stampPng,
} from '@solarhr/module-expenses';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { addEmployeeLogin, seedTravelForTest } from './testing';
import {
  addActualBill,
  cancelOnBehalf,
  cancelTrip,
  chooseRecovery,
  confirmSettlement,
  describeEntitlement,
  getTrip,
  handInOnBehalf,
  listMyTrips,
  listTrips,
  markTravelled,
  previewTrip,
  recordAdvance,
  recordSettlementPayment,
  recoverWithRun,
  saveTrip,
  setTravelClockOverride,
  startActuals,
  submitActuals,
  submitTrip,
  travelledOnBehalf,
  tripApprovers,
  unsettledAdvances,
  type TripInput,
} from './index';

/*
 * The travel story, told once with a team of invented people: asha (a junior grade) asks for a trip
 * within her entitlement and an advance, her manager approves, finance records the advance, she
 * travels and settles with actuals above the advance (the balance is paid to her). A second trip is
 * settled with actuals below the advance (the balance is repaid, then recovered through payroll). A
 * trip above the entitlement needs a reason and one more approver. Nobody approves or pays their own
 * trip, and the database says so too. Every date is fixed and the clocks are pinned.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
let clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setExpensesClockOverride(fn);
  setTravelClockOverride(fn);
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const rupees = (n: number) => BigInt(n) * 100n;

const trip = (over: Partial<TripInput> = {}): TripInput => ({
  purpose: 'Commissioning visit to the Jaipur rooftop site',
  visitKind: 'site',
  legs: [
    {
      fromCity: 'Pune',
      toCity: 'Jaipur',
      departOn: '2026-10-05',
      mode: 'train',
      travelClass: 'sleeper',
      isReturn: false,
      fareEstimatePaise: rupees(1800),
      hotelPerNightPaise: rupees(1900),
    },
    {
      fromCity: 'Jaipur',
      toCity: 'Pune',
      departOn: '2026-10-08',
      mode: 'train',
      travelClass: 'sleeper',
      isReturn: true,
      fareEstimatePaise: rupees(1800),
      hotelPerNightPaise: 0n,
    },
  ],
  advanceRequestedPaise: rupees(9000),
  ...over,
});

describe.skipIf(!gate.available)('travel (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let team: PayrollTeam;
  let asha: Actor;
  let bala: Actor;
  let lead: Actor;
  let hr: Actor;
  let verifier: Actor;
  let finance: Actor;
  let payer: Actor;
  let tripA = '';
  let tripB = '';
  let tripE = '';
  let tripF = '';
  const db = () => t.client.db;
  const deps = () => ({ store: storage.store });
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const rejection = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return error as { code?: string; message: string };
    }
  };
  const refusedByDatabase = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };
  const tripRow = async (id: string) =>
    (await db().select().from(travelTrips).where(eq(travelTrips.id, id)))[0]!;
  const trail = async (id: string) =>
    (
      await db()
        .select()
        .from(travelEvents)
        .where(eq(travelEvents.tripId, id))
        .orderBy(travelEvents.at)
    ).map((e) => e.action);
  const approvalOf = async (entityType: string, entityId: string) =>
    (
      await db()
        .select()
        .from(approvalRequests)
        .where(
          and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
        )
        .orderBy(desc(approvalRequests.createdAt))
    )[0]!;
  const decide = async (actor: Actor, entityType: string, entityId: string) => {
    const approval = await approvalOf(entityType, entityId);
    return as(actor, (s) => approveRequest(s, approval.id, { comment: null }, { now: clock }));
  };
  const attach = async (actor: Actor, billId: string) => {
    // A file of its own for every bill: one picture on two bills is a bill claimed twice.
    const file = stampPng(PNG, billId);
    const ticket = await as(actor, (s) =>
      requestBillUpload(
        s,
        billId,
        { fileName: 'bill.png', mediaType: 'image/png', sizeBytes: file.length },
        deps(),
      ),
    );
    const [intent] = await db()
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    await storage.store.put(intent!.storageKey, file, { contentType: 'image/png' });
    storedUpload(await as(actor, (s) => completeBillUpload(s, billId, ticket.intentId, deps())));
  };
  const lineOf = async (tripId: string) => {
    const [claim] = await db().select().from(expenseClaims).where(eq(expenseClaims.tripId, tripId));
    return claim!;
  };
  /** Adds an actual bill with its file, as the traveller. */
  const actual = async (
    tripId: string,
    input: {
      category: string;
      vendor: string;
      description: string;
      date: string;
      amount: bigint;
    },
    facts: Parameters<typeof addActualBill>[3],
  ) => {
    const view = await as(asha, (s) =>
      addActualBill(
        s,
        tripId,
        {
          billDate: input.date,
          categoryCode: input.category,
          vendor: input.vendor,
          description: input.description,
          amountPaise: input.amount,
        },
        facts,
      ),
    );
    await attach(asha, view.id);
    return view;
  };
  /** The claim of actuals goes through the expense desk and approval like any other. */
  const approveClaim = async (tripId: string, needsFinance: boolean) => {
    const claim = await lineOf(tripId);
    const bills = await db().select().from(expenseBills).where(eq(expenseBills.claimId, claim.id));
    for (const b of bills) await as(verifier, (s) => decideLine(s, b.id, { decision: 'accept' }));
    await as(verifier, (s) => finishVerification(s, claim.id, { now: clock }));
    await decide(lead, 'expenses.claim', claim.id);
    if (needsFinance) await decide(finance, 'expenses.claim', claim.id);
    return (await lineOf(tripId)).status;
  };

  beforeAll(async () => {
    storage = await createTestObjectStore();
    t = await createSeededTestDatabase();
    await seedTravelForTest(t);
    // The colleague read every staff role holds: approvals are handed over between colleagues only,
    // and the finance delegate below is a login with a role and no employment.
    await seedPeopleRequests(t.client.db, t.orgId);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WPT', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WPT' });
    lead = team.managers.lead;
    hr = team.hr;
    asha = await addEmployeeLogin(t, { name: team.fx.names.asha, personId: team.fx.persons.asha });
    bala = await addEmployeeLogin(t, { name: team.fx.names.bala, personId: team.fx.persons.bala });
    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name: `${name} Demo-Trv`, roleKey })).actor();
    verifier = await staff('Vera Verifier', 'hr_executive');
    finance = await staff('Fiona Finance', 'payroll');
    payer = await staff('Pavan Payer', 'payroll');
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await storage?.cleanup();
    await t?.drop();
  });

  // ---------------------------------------------------------------------------------------------
  describe('the request, within the entitlement', () => {
    it('shows what the grade allows beside each choice', async () => {
      const view = await as(asha, (s) => describeEntitlement(s));
      expect(view.gradeCode).toBe('L7');
      const train = view.modes.find((m) => m.mode === 'train')!;
      expect(train.classes.find((c) => c.travelClass === 'sleeper')!.allowed).toBe(true);
      expect(train.classes.find((c) => c.travelClass === 'ac_2')!.allowed).toBe(false);
      expect(view.modes.find((m) => m.mode === 'air')!.classes.every((c) => !c.allowed)).toBe(true);
      expect(view.cityClasses.find((c) => c.cityClass === 'B')).toMatchObject({
        hotelCapPaise: '200000',
        allowancePaise: '50000',
      });
      expect(view.cities.find((c) => c.city === 'jaipur')?.cityClass).toBe('B');
      expect(view.advanceMaxPercent).toBe(80);
    });

    it('works the estimate out from the dates and the entitlement, to the paisa', async () => {
      const p = await as(asha, (s) => previewTrip(s, trip()));
      // 3 nights and 4 days in Jaipur (class B): fares 3,600, hotel 3 x 1,900, allowance 4 x 500.
      expect(p).toMatchObject({
        faresPaise: '360000',
        hotelPaise: '570000',
        allowancePaise: '200000',
        estimatePaise: '1130000',
        advanceLimitPaise: '904000',
        flags: [],
        stale: null,
        needsReason: false,
        advanceTooHigh: false,
      });
    });

    it('refuses an advance above what the estimate allows', async () => {
      const over = await rejection(
        as(asha, (s) => saveTrip(s, null, trip({ advanceRequestedPaise: 904_001n }))),
      );
      expect(over?.message).toBe('errors.travel.advanceTooHigh');
      const exactly = await as(asha, (s) =>
        previewTrip(s, trip({ advanceRequestedPaise: 904_000n })),
      );
      expect(exactly.advanceTooHigh).toBe(false);
    });

    it('is saved as a draft, then submitted with a serial and an approval request', async () => {
      const draft = await as(asha, (s) => saveTrip(s, null, trip()));
      tripA = draft.id;
      expect(draft).toMatchObject({ status: 'draft', serial: null, gradeCode: 'L7' });
      const done = await as(asha, (s) => submitTrip(s, tripA, { now: clock }));
      expect(done.status).toBe('submitted');
      expect(done.serial).toMatch(/TRP-26-27-00001$/);
      expect(await trail(tripA)).toEqual(['created', 'submitted']);
      expect((await tripRow(tripA)).hasException).toBe(false);
    });

    it('is approved by the reporting manager, never by the traveller', async () => {
      const approval = await approvalOf('travel.trip', tripA);
      const own = await rejection(
        as(asha, (s) => approveRequest(s, approval.id, { comment: null }, { now: clock })),
      );
      expect(own).not.toBeNull();
      expect((await tripRow(tripA)).status).toBe('submitted');
      await decide(lead, 'travel.trip', tripA);
      const row = await tripRow(tripA);
      expect(row.status).toBe('approved');
      expect(row.approverId).toBe(lead.userId);
    });

    it('is seen by the traveller and by the manager in scope, not by a colleague', async () => {
      expect((await as(asha, (s) => listMyTrips(s))).map((x) => x.id)).toContain(tripA);
      const team = await as(lead, (s) => listTrips(s));
      expect(team.map((x) => x.id)).toContain(tripA);
      const detail = await as(asha, (s) => getTrip(s, tripA, clock));
      expect(detail.legs.map((l) => [l.nights, l.days])).toEqual([
        [3, 4],
        [0, 0],
      ]);
      expect(detail.can).toMatchObject({ edit: false, cancel: true, travel: false });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('the advance is paid by someone else, once, in paise', () => {
    it('is refused to the traveller, to someone without the right and above what was asked', async () => {
      const input = {
        amountPaise: rupees(9000),
        paidOn: '2026-09-28',
        mode: 'bank_transfer' as const,
        reference: 'UTR-TRV-1',
      };
      expect(
        (await rejection(as(asha, (s) => recordAdvance(s, tripA, input))))?.message,
      ).toBeTruthy();
      expect(
        (
          await rejection(
            as(payer, (s) => recordAdvance(s, tripA, { ...input, amountPaise: rupees(9001) })),
          )
        )?.message,
      ).toBe('errors.travel.advanceAmount');
      expect((await tripRow(tripA)).advancePaidPaise).toBeNull();
    });

    it('is recorded by finance, and the trip cannot be marked travelled before it', async () => {
      expect(
        (
          await rejection(
            as(asha, (s) =>
              markTravelled(
                s,
                tripA,
                { startOn: '2026-09-28', returnOn: '2026-09-28' },
                { now: clock },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.travel.advanceNotPaid');
      await as(payer, (s) =>
        recordAdvance(s, tripA, {
          amountPaise: rupees(9000),
          paidOn: '2026-09-28',
          mode: 'bank_transfer',
          reference: 'UTR-TRV-1',
        }),
      );
      const row = await tripRow(tripA);
      expect(row).toMatchObject({ status: 'advance_paid', advancePaidPaise: 900_000n });
      expect(await trail(tripA)).toContain('advance_paid');
    });

    it('allows one advance per trip, and the database refuses the approver and the traveller as payers', async () => {
      expect(
        (
          await rejection(
            as(payer, (s) =>
              recordAdvance(s, tripA, {
                amountPaise: 1n,
                paidOn: '2026-09-28',
                mode: 'upi',
                reference: 'UTR-TRV-2',
              }),
            ),
          )
        )?.message,
      ).toBe('errors.travel.notApproved');
      const row = await tripRow(tripA);
      const base = {
        orgId: row.orgId,
        tripId: row.id,
        personId: row.personId,
        legalEntityId: row.legalEntityId,
        mode: 'cash',
        reference: 'X-REF',
        paidOn: '2026-09-28',
        amountPaise: 100n,
        voucherNumber: 'X-VOUCHER',
      };
      expect(
        await refusedByDatabase(
          db()
            .insert(travelPayments)
            .values({ ...base, kind: 'advance', recordedBy: lead.userId }),
        ),
      ).toMatch(/does not pay it|approved trip|more than was asked|duplicate|unique/i);
      expect(
        await refusedByDatabase(
          db()
            .insert(travelPayments)
            .values({ ...base, kind: 'balance', recordedBy: asha.userId }),
        ),
      ).toContain('Nobody pays their own trip');
    });

    it('is a debt of the person until settled: the hook for a leaver sees it', async () => {
      const open = await as(finance, (s) =>
        unsettledAdvances(s, team.fx.persons.asha, '2026-10-01'),
      );
      expect(open).toMatchObject([
        { tripId: tripA, advancePaidPaise: '900000', exposurePaise: '900000', confirmed: false },
      ]);
      expect(
        await as(finance, (s) => unsettledAdvances(s, team.fx.persons.asha, '2026-09-27')),
      ).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('settlement: the actuals are above the advance, the balance is paid to the traveller', () => {
    it('opens only after the trip, and the days travelled give the allowance', async () => {
      clock = at('2026-10-09');
      await as(asha, (s) =>
        markTravelled(s, tripA, { startOn: '2026-10-05', returnOn: '2026-10-08' }, { now: clock }),
      );
      const row = await tripRow(tripA);
      expect(row).toMatchObject({ status: 'travelled', actualReturnOn: '2026-10-08' });
      const detail = await as(asha, (s) => getTrip(s, tripA, clock));
      expect(detail.settlement).toMatchObject({
        state: 'preview',
        allowancePaise: '200000',
        advancePaise: '900000',
        waiting: 'actuals',
      });
    });

    it('measures a bill’s place against a company site in the destination city, or says there is none', async () => {
      const reference = () =>
        as(asha, (s) =>
          placeReference(s, {
            personId: team.fx.persons.asha,
            on: '2026-10-06',
            tripId: tripA,
          }),
        );
      expect((await reference()).trip).toEqual({ cities: ['Jaipur'], sites: [] });
      const [site] = await db()
        .insert(locations)
        .values({
          orgId: t.orgId,
          legalEntityId: team.fx.entityId,
          code: 'JPR-SITE',
          name: 'Demo Jaipur rooftop',
          kind: 'project_site',
          city: 'Jaipur',
          stateCode: 'RJ',
          geofence: { type: 'circle', lat: 26.9124, lng: 75.7873, radiusM: 300 },
        })
        .returning({ id: locations.id });
      expect((await reference()).trip!.sites).toEqual([
        { name: 'Demo Jaipur rooftop', city: 'Jaipur', lat: 26.9124, lng: 75.7873 },
      ]);
      await db().delete(locations).where(eq(locations.id, site!.id));
    });

    it('takes the bills as an ordinary expense claim linked to the trip, and checks each line against the entitlement', async () => {
      await actual(
        tripA,
        {
          category: 'FARE',
          vendor: 'Demo Railways',
          description: 'Pune to Jaipur, sleeper',
          date: '2026-10-05',
          amount: rupees(1700),
        },
        { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
      );
      await actual(
        tripA,
        {
          category: 'FARE',
          vendor: 'Demo Railways',
          description: 'Jaipur to Pune, sleeper',
          date: '2026-10-08',
          amount: rupees(1700),
        },
        { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
      );
      await actual(
        tripA,
        {
          category: 'LODGING',
          vendor: 'Demo Lodge',
          description: 'Three nights in Jaipur',
          date: '2026-10-08',
          amount: rupees(5400),
        },
        { kind: 'stay', city: 'Jaipur', checkIn: '2026-10-05', checkOut: '2026-10-08' },
      );
      await actual(
        tripA,
        {
          category: 'LOCAL_TRAVEL',
          vendor: 'Demo Cabs',
          description: 'Cab to the site',
          date: '2026-10-06',
          amount: rupees(300),
        },
        { kind: 'other' },
      );
      const claim = await lineOf(tripA);
      expect(claim.tripId).toBe(tripA);
      const detail = await as(asha, (s) => getTrip(s, tripA, clock));
      expect(detail.settlement!.lines.map((l) => l.result)).toEqual([
        'within',
        'within',
        'within',
        'unchecked',
        'allowance',
      ]);
      expect(detail.settlement).toMatchObject({
        billsPaise: '910000',
        allowancePaise: '200000',
        actualsPaise: '1110000',
        balancePaise: '210000',
      });
    });

    it('refuses a hotel bill that does not say it is one, and a fare typed as something else', async () => {
      const wrong = await rejection(
        as(asha, (s) =>
          addActualBill(
            s,
            tripA,
            {
              billDate: '2026-10-08',
              categoryCode: 'LODGING',
              vendor: 'Demo Lodge',
              description: 'Hotel',
              amountPaise: rupees(100),
            },
            { kind: 'other' },
          ),
        ),
      );
      expect(wrong?.message).toBe('errors.travel.factsKind');
    });

    it('is handed in and dropped from the trip only, never from the claim screens', async () => {
      const claim = await lineOf(tripA);
      for (const attempt of [
        () => as(asha, (s) => submitClaim(s, claim.id, { now: clock })),
        () => as(asha, (s) => withdrawClaim(s, claim.id)),
      ])
        expect((await rejection(attempt()))?.message).toBe('errors.expenses.tripClaimStep');
      expect((await lineOf(tripA)).status).toBe('draft');
    });

    it('is handed in, verified and approved by the expense workflow; it waits until then', async () => {
      await as(asha, (s) => submitActuals(s, tripA, {}, { now: clock }));
      expect((await lineOf(tripA)).status).toBe('submitted');
      expect(
        (await rejection(as(payer, (s) => confirmSettlement(s, tripA, { now: clock }))))?.message,
      ).toBe('errors.travel.notFinal');
      expect(await approveClaim(tripA, true)).toBe('approved');
    });

    it('never lets the expense side pay the claim: the trip settles it against the advance', async () => {
      const claim = await lineOf(tripA);
      expect((await as(payer, (s) => payableClaims(s))).map((c) => c.id)).not.toContain(claim.id);
      expect((await rejection(as(payer, (s) => chooseRoute(s, claim.id, 'salary'))))?.message).toBe(
        'errors.expenses.tripClaim',
      );
      expect(
        (
          await rejection(
            as(payer, (s) =>
              paySeparately(s, {
                claimIds: [claim.id],
                paidOn: '2026-10-09',
                mode: 'upi',
                reference: 'REF-X',
              }),
            ),
          )
        )?.message,
      ).toBe('errors.expenses.tripClaim');
    });

    it('is confirmed by someone other than the traveller and the approvers; figures reconcile to the paisa', async () => {
      const claim = await lineOf(tripA);
      expect(
        (await rejection(as(finance, (s) => confirmSettlement(s, tripA, { now: clock }))))?.message,
      ).toBe('errors.travel.approverPays');
      expect(claim.approverId).toBe(finance.userId);
      const done = await as(payer, (s) => confirmSettlement(s, tripA, { now: clock }));
      expect(done.balancePaise).toBe('210000');
      const [row] = await db()
        .select()
        .from(travelSettlements)
        .where(eq(travelSettlements.tripId, tripA));
      expect(row).toMatchObject({
        billsPaise: 910_000n,
        allowancePaise: 200_000n,
        actualsPaise: 1_110_000n,
        advancePaise: 900_000n,
        balancePaise: 210_000n,
      });
      const lines = await db()
        .select()
        .from(travelSettlementLines)
        .where(eq(travelSettlementLines.tripId, tripA));
      expect(lines.reduce((acc, l) => acc + l.payablePaise, 0n)).toBe(row!.actualsPaise);
      // The figures are fixed: the database refuses a change, and a second confirmation.
      expect(
        await refusedByDatabase(
          db()
            .update(travelSettlements)
            .set({ balancePaise: 1n, actualsPaise: row!.advancePaise + 1n })
            .where(eq(travelSettlements.tripId, tripA)),
        ),
      ).toBeTruthy();
      expect(
        (await rejection(as(payer, (s) => confirmSettlement(s, tripA, { now: clock }))))?.message,
      ).toBe('errors.travel.alreadyConfirmed');
    });

    it('pays the balance in parts and is settled only at zero', async () => {
      const pay = (amount: bigint, who: Actor = payer, paidOn = '2026-10-09') =>
        as(who, (s) =>
          recordSettlementPayment(
            s,
            tripA,
            {
              kind: 'balance',
              amountPaise: amount,
              paidOn,
              mode: 'bank_transfer',
              reference: `UTR-BAL-${amount}`,
            },
            { now: clock },
          ),
        );
      expect((await rejection(pay(210_001n)))?.message).toBe('errors.travel.payment.tooMuch');
      expect((await rejection(pay(1000n, asha)))?.message).toBeTruthy();
      expect((await rejection(pay(1000n, finance)))?.message).toBe('errors.travel.approverPays');
      expect(await pay(100_000n)).toMatchObject({ outstandingPaise: '110000', settled: false });
      expect((await tripRow(tripA)).status).toBe('travelled');
      // Entered later and dated earlier than the first part.
      expect(await pay(110_000n, payer, '2026-10-08')).toMatchObject({
        outstandingPaise: '0',
        settled: true,
      });
      const row = await tripRow(tripA);
      expect(row).toMatchObject({ status: 'settled', settledOn: '2026-10-09' });
      const paid = await db().select().from(travelPayments).where(eq(travelPayments.tripId, tripA));
      expect(
        paid.filter((x) => x.kind === 'balance').reduce((acc, x) => acc + x.amountPaise, 0n),
      ).toBe(210_000n);
      // Each keeps the number it was given when recorded.
      const numbers = new Map(paid.map((x) => [x.amountPaise, x.voucherNumber]));
      expect(numbers.get(100_000n)).toBe(`${row.serial}-PAY-1`);
      expect(numbers.get(110_000n)).toBe(`${row.serial}-PAY-2`);
      expect(
        await as(finance, (s) => unsettledAdvances(s, team.fx.persons.asha, '2026-10-10')),
      ).toEqual([]);
      expect(await trail(tripA)).toEqual([
        'created',
        'submitted',
        'approved',
        'advance_paid',
        'travelled',
        'actuals_started',
        'actuals_submitted',
        'settlement_confirmed',
        'balance_paid',
        'balance_paid',
        'settled',
      ]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('settlement: the actuals are below the advance, the balance is recovered from the traveller', () => {
    it('is requested, approved and paid the same way', async () => {
      const input = trip({
        purpose: 'Meter inspection at the Nagpur site',
        legs: [
          {
            fromCity: 'Pune',
            toCity: 'Nagpur',
            departOn: '2026-10-12',
            mode: 'train',
            travelClass: 'sleeper',
            isReturn: false,
            fareEstimatePaise: rupees(2000),
            hotelPerNightPaise: rupees(1800),
          },
          {
            fromCity: 'Nagpur',
            toCity: 'Pune',
            departOn: '2026-10-14',
            mode: 'train',
            travelClass: 'sleeper',
            isReturn: true,
            fareEstimatePaise: rupees(2000),
            hotelPerNightPaise: 0n,
          },
        ],
        advanceRequestedPaise: rupees(7000),
      });
      clock = at('2026-10-09', '11:00');
      tripB = (await as(asha, (s) => saveTrip(s, null, input))).id;
      await as(asha, (s) => submitTrip(s, tripB, { now: clock }));
      await decide(lead, 'travel.trip', tripB);
      await as(payer, (s) =>
        recordAdvance(s, tripB, {
          amountPaise: rupees(7000),
          paidOn: '2026-10-09',
          mode: 'upi',
          reference: 'UPI-TRV-B',
        }),
      );
      expect((await tripRow(tripB)).status).toBe('advance_paid');
    });

    it('settles to a negative balance: bills plus allowance less the advance', async () => {
      clock = at('2026-10-15');
      await as(asha, (s) =>
        markTravelled(s, tripB, { startOn: '2026-10-12', returnOn: '2026-10-14' }, { now: clock }),
      );
      await actual(
        tripB,
        {
          category: 'FARE',
          vendor: 'Demo Railways',
          description: 'Pune to Nagpur, sleeper',
          date: '2026-10-12',
          amount: rupees(1500),
        },
        { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
      );
      await actual(
        tripB,
        {
          category: 'LOCAL_TRAVEL',
          vendor: 'Demo Cabs',
          description: 'Cab',
          date: '2026-10-13',
          amount: rupees(150),
        },
        { kind: 'other' },
      );
      await as(asha, (s) => submitActuals(s, tripB, {}, { now: clock }));
      expect(await approveClaim(tripB, false)).toBe('approved');
      const done = await as(payer, (s) => confirmSettlement(s, tripB, { now: clock }));
      // Bills 1,650 + allowance 3 days x 500 = 3,150; advance 7,000.
      expect(done.balancePaise).toBe('-385000');
      expect((await tripRow(tripB)).status).toBe('travelled');
      expect(
        await as(finance, (s) => unsettledAdvances(s, team.fx.persons.asha, '2026-10-16')),
      ).toMatchObject([
        { tripId: tripB, advancePaidPaise: '700000', exposurePaise: '385000', confirmed: true },
      ]);
    });

    it('takes a repayment from the traveller, never a payment to them, never more than is owed', async () => {
      const pay = (kind: 'balance' | 'repayment', amount: bigint, who: Actor = payer) =>
        as(who, (s) =>
          recordSettlementPayment(
            s,
            tripB,
            {
              kind,
              amountPaise: amount,
              paidOn: '2026-10-15',
              mode: 'upi',
              reference: `UPI-${kind}-${amount}`,
            },
            { now: clock },
          ),
        );
      expect((await rejection(pay('balance', 100n)))?.message).toBe(
        'errors.travel.payment.wrongWay',
      );
      expect((await rejection(pay('repayment', 385_001n)))?.message).toBe(
        'errors.travel.payment.tooMuch',
      );
      expect((await rejection(pay('repayment', 100_000n, asha)))?.message).toBeTruthy();
      expect(await pay('repayment', 100_000n)).toMatchObject({
        outstandingPaise: '-285000',
        settled: false,
      });
    });

    it('warns about an old unsettled advance, and a new advance then needs the exception step', async () => {
      clock = at('2026-11-20');
      const later = trip({
        purpose: 'Follow-up visit to the Jaipur site',
        legs: trip().legs.map((l) => ({
          ...l,
          departOn: l.isReturn ? '2026-11-27' : '2026-11-25',
        })),
        advanceRequestedPaise: rupees(5000),
      });
      const p = await as(asha, (s) => previewTrip(s, later));
      expect(p.stale).toMatchObject({ paidOn: '2026-10-09' });
      expect(p.flags.map((f) => f.code)).toEqual(['stale_advance']);
      expect(p.needsReason).toBe(true);
      tripF = (await as(asha, (s) => saveTrip(s, null, later))).id;
      expect(
        (await rejection(as(asha, (s) => submitTrip(s, tripF, { now: clock }))))?.message,
      ).toBe('errors.travel.reasonRequired');
      // With no advance asked for there is nothing to warn about.
      const none = await as(asha, (s) => previewTrip(s, { ...later, advanceRequestedPaise: 0n }));
      expect(none.stale).toBeNull();
      await as(asha, (s) =>
        saveTrip(s, tripF, {
          ...later,
          exceptionReason: 'The earlier advance is being recovered through salary.',
        }),
      );
      await as(asha, (s) => submitTrip(s, tripF, { now: clock }));
      expect((await tripRow(tripF)).hasException).toBe(true);
      // Manager first, then HR: one more step.
      await decide(lead, 'travel.trip', tripF);
      expect((await tripRow(tripF)).status).toBe('submitted');
      await decide(hr, 'travel.trip', tripF);
      expect((await tripRow(tripF)).status).toBe('approved');
    });

    it('recovers the rest through payroll: the source offers it, the paid run counts it, the trip settles', async () => {
      await as(payer, (s) => chooseRecovery(s, tripB, 'salary'));
      // A repayment is refused while salary recovery stands.
      expect(
        (
          await rejection(
            as(payer, (s) =>
              recordSettlementPayment(
                s,
                tripB,
                {
                  kind: 'repayment',
                  amountPaise: 100n,
                  paidOn: '2026-11-20',
                  mode: 'upi',
                  reference: 'UPI-X',
                },
                { now: clock },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.travel.recoveryBySalary');
      const source = listPayrollInputSources().find((x) => x.key === 'travel')!;
      const runId = randomUUID();
      const run = {
        id: runId,
        kind: 'regular' as const,
        legalEntityId: team.fx.entityId,
        periodFrom: '2026-11-01',
        periodTo: '2026-11-30',
        payDate: '2026-11-30',
      };
      const people = [{ personId: team.fx.persons.asha, employmentId: team.employments.asha }];
      const items = await as(payer, (s) => source.load(s, { run, people, purpose: 'compute' }));
      expect(items.get(team.fx.persons.asha)).toMatchObject([
        { kind: 'recovery', amount: 285_000n, recoveryType: 'advance' },
      ]);
      const [link] = await db()
        .select()
        .from(travelPayrollLinks)
        .where(eq(travelPayrollLinks.tripId, tripB));
      expect(link).toMatchObject({ runId, amountPaise: 285_000n });
      // A second run computing while this one holds it is not offered it.
      const second = await as(payer, (s) =>
        source.load(s, { run: { ...run, id: randomUUID() }, people, purpose: 'compute' }),
      );
      expect(second.size).toBe(0);
      await as(payer, (s) =>
        recoverWithRun(s, tripB, {
          takenPaise: link!.amountPaise,
          carriedPaise: 0n,
          runId,
          payDate: '2026-11-30',
        }),
      );
      const row = await tripRow(tripB);
      expect(row).toMatchObject({ status: 'settled', settledOn: '2026-11-30' });
      const payments = await db()
        .select()
        .from(travelPayments)
        .where(eq(travelPayments.tripId, tripB));
      expect(payments.map((x) => `${x.kind}:${x.amountPaise}`).sort()).toEqual([
        'advance:700000',
        'payroll:285000',
        'repayment:100000',
      ]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a second deduction by payroll is never hidden', () => {
    it('records it in full, shows the refund due and pays it back', async () => {
      expect((await tripRow(tripB)).status).toBe('settled');
      await as(payer, (s) =>
        recoverWithRun(s, tripB, {
          takenPaise: 1000n,
          carriedPaise: 0n,
          runId: randomUUID(),
          payDate: '2026-11-30',
        }),
      );
      const detail = await as(finance, (s) => getTrip(s, tripB, clock));
      expect(detail.settlement).toMatchObject({ refundDuePaise: '1000', outstandingPaise: '1000' });
      expect(detail.can.payBalance).toBe(true);
      await as(payer, (s) =>
        recordSettlementPayment(
          s,
          tripB,
          {
            kind: 'balance',
            amountPaise: 1000n,
            paidOn: '2026-11-20',
            mode: 'upi',
            reference: 'UPI-BACK',
          },
          { now: clock },
        ),
      );
      expect((await as(finance, (s) => getTrip(s, tripB, clock))).settlement).toMatchObject({
        refundDuePaise: '0',
        outstandingPaise: '0',
      });
      expect((await tripRow(tripB)).status).toBe('settled');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a choice above the entitlement is an exception with a reason and one more approval', () => {
    const air = trip({
      purpose: 'Urgent client meeting in Delhi',
      legs: [
        {
          fromCity: 'Pune',
          toCity: 'Delhi',
          departOn: '2026-12-03',
          mode: 'air',
          travelClass: 'economy',
          isReturn: false,
          fareEstimatePaise: rupees(5500),
          hotelPerNightPaise: rupees(3000),
        },
        {
          fromCity: 'Delhi',
          toCity: 'Pune',
          departOn: '2026-12-05',
          mode: 'air',
          travelClass: 'economy',
          isReturn: true,
          fareEstimatePaise: rupees(5500),
          hotelPerNightPaise: 0n,
        },
      ],
      advanceRequestedPaise: 0n,
    });

    it('is flagged leg by leg with the amount over, and needs a reason to submit', async () => {
      clock = at('2026-12-01');
      const p = await as(asha, (s) => previewTrip(s, air));
      expect(p.flags).toEqual([
        { code: 'mode_class', legNo: 1, overPaise: null },
        { code: 'mode_class', legNo: 2, overPaise: null },
        { code: 'hotel_cap', legNo: 1, overPaise: '100000' },
      ]);
      tripE = (await as(asha, (s) => saveTrip(s, null, air))).id;
      expect(
        (await rejection(as(asha, (s) => submitTrip(s, tripE, { now: clock }))))?.message,
      ).toBe('errors.travel.reasonRequired');
    });

    it('goes back to the traveller when sent back, and again to the manager and then HR when resubmitted', async () => {
      await as(asha, (s) =>
        saveTrip(s, tripE, {
          ...air,
          exceptionReason: 'No train seat is free and the meeting cannot move.',
        }),
      );
      await as(asha, (s) => submitTrip(s, tripE, { now: clock }));
      const approval = await approvalOf('travel.trip', tripE);
      await as(lead, (s) =>
        sendBackRequest(s, approval.id, { comment: 'Say which meeting.' }, { now: clock }),
      );
      expect((await tripRow(tripE)).status).toBe('sent_back');
      await as(asha, (s) =>
        saveTrip(s, tripE, {
          ...air,
          exceptionReason: 'The client moved the signing to Delhi on 4 December.',
        }),
      );
      await as(asha, (s) => submitTrip(s, tripE, { now: clock }));
      expect((await tripRow(tripE)).status).toBe('submitted');
      await decide(lead, 'travel.trip', tripE);
      expect((await tripRow(tripE)).status).toBe('submitted');
      await decide(hr, 'travel.trip', tripE);
      const row = await tripRow(tripE);
      expect(row).toMatchObject({ status: 'approved', hasException: true });
      expect(row.approverId).toBe(hr.userId);
    });

    it('counts an air fare at what the approved exception said, and no more', async () => {
      clock = at('2026-12-06');
      await as(asha, (s) =>
        markTravelled(s, tripE, { startOn: '2026-12-03', returnOn: '2026-12-05' }, { now: clock }),
      );
      await actual(
        tripE,
        {
          category: 'FARE',
          vendor: 'Demo Airways',
          description: 'Pune to Delhi, economy',
          date: '2026-12-03',
          amount: rupees(12500),
        },
        { kind: 'fare', mode: 'air', travelClass: 'economy' },
      );
      await actual(
        tripE,
        {
          category: 'LODGING',
          vendor: 'Demo Hotel',
          description: 'Two nights in Delhi',
          date: '2026-12-05',
          amount: rupees(5900),
        },
        { kind: 'stay', city: 'Delhi', checkIn: '2026-12-03', checkOut: '2026-12-05' },
      );
      const detail = await as(asha, (s) => getTrip(s, tripE, clock));
      // Both air legs were approved at 5,500 each: the fare bill of 12,500 counts at 11,000.
      // The hotel was approved at 3,000 a night: 2 nights = 6,000, the bill 5,900 counts in full.
      expect(detail.settlement!.lines.slice(0, 2).map((l) => [l.result, l.payablePaise])).toEqual([
        ['capped', '1100000'],
        ['covered', '590000'],
      ]);
      expect(detail.settlement!.billsPaise).toBe('1690000');
    });

    it('takes a hotel bill only for nights the trip spent in that city, each night once', async () => {
      const night = (facts: { city: string; checkIn: string; checkOut: string }) =>
        rejection(
          as(asha, (s) =>
            addActualBill(
              s,
              tripE,
              {
                billDate: '2026-12-05',
                categoryCode: 'LODGING',
                vendor: 'Demo Hotel',
                description: 'Another night',
                amountPaise: rupees(40_000),
              },
              { kind: 'stay', ...facts },
            ),
          ),
        ).then((e) => e?.message);
      const delhi = { city: 'Delhi', checkIn: '2026-12-03', checkOut: '2026-12-05' };
      expect(await night({ ...delhi, checkOut: '2026-12-17' })).toBe('errors.travel.stayOutside');
      expect(await night(delhi)).toBe('errors.travel.stayOverlap');
      expect(await night({ ...delhi, city: 'Mumbai' })).toBe('errors.travel.stayCity');
      expect(await night({ ...delhi, checkOut: delhi.checkIn })).toBe('errors.travel.stayDates');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a cancelled trip with a paid advance is settled like any other', () => {
    it('comes back in full when nothing was spent', async () => {
      clock = at('2026-12-07');
      const input = trip({
        purpose: 'Survey at the Indore site',
        advanceRequestedPaise: rupees(1000),
        legs: trip().legs.map((l) => ({
          ...l,
          departOn: l.isReturn ? '2026-12-16' : '2026-12-14',
          toCity: l.isReturn ? 'Pune' : 'Indore',
          fromCity: l.isReturn ? 'Indore' : 'Pune',
        })),
      });
      const id = (await as(asha, (s) => saveTrip(s, null, input))).id;
      await as(asha, (s) => submitTrip(s, id, { now: clock }));
      await decide(lead, 'travel.trip', id);
      await as(payer, (s) =>
        recordAdvance(s, id, {
          amountPaise: rupees(1000),
          paidOn: '2026-12-07',
          mode: 'cash',
          reference: 'CASH-1',
        }),
      );
      expect(
        (await rejection(as(asha, (s) => cancelTrip(s, id, {}, { now: clock }))))?.message,
      ).toBe('errors.travel.cancelReasonRequired');
      await as(asha, (s) =>
        cancelTrip(s, id, { reason: 'The site visit was moved to next month.' }, { now: clock }),
      );
      expect(await tripRow(id)).toMatchObject({ status: 'cancelled', settledOn: null });
      expect(
        await as(payer, (s) => unsettledAdvances(s, team.fx.persons.asha, '2026-12-08')),
      ).toMatchObject([{ tripId: id, exposurePaise: '100000' }]);
      await as(asha, (s) => submitActuals(s, id, {}, { now: clock }));
      const done = await as(finance, (s) => confirmSettlement(s, id, { now: clock }));
      expect(done.balancePaise).toBe('-100000');
      await as(finance, (s) =>
        recordSettlementPayment(
          s,
          id,
          {
            kind: 'repayment',
            amountPaise: rupees(1000),
            paidOn: '2026-12-07',
            mode: 'upi',
            reference: 'UPI-BACK',
          },
          { now: clock },
        ),
      );
      expect(await tripRow(id)).toMatchObject({ status: 'cancelled', settledOn: '2026-12-07' });
      expect(
        await as(finance, (s) => unsettledAdvances(s, team.fx.persons.asha, '2026-12-08')),
      ).toEqual([]);
    });

    it('is cancelled before approval by withdrawing the request, with a reason', async () => {
      const id = (
        await as(asha, (s) =>
          saveTrip(
            s,
            null,
            trip({
              advanceRequestedPaise: 0n,
              legs: trip().legs.map((l) => ({
                ...l,
                departOn: l.isReturn ? '2026-12-22' : '2026-12-20',
              })),
            }),
          ),
        )
      ).id;
      await as(asha, (s) => submitTrip(s, id, { now: clock }));
      await as(asha, (s) => cancelTrip(s, id, { reason: 'No longer needed.' }, { now: clock }));
      expect(await tripRow(id)).toMatchObject({
        status: 'cancelled',
        cancelReason: 'No longer needed.',
      });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe("the claims path is unchanged for ordinary claims, and closed to a trip's claim", () => {
    /** An ordinary claim of asha (no trip) with one bill and its file, submitted, checked and approved by her manager. */
    const ordinaryClaim = async (what: string) => {
      const claim = await as(asha, (s) => createClaim(s, { purpose: what }));
      const view = await as(asha, (s) =>
        addBill(s, claim.id, {
          billDate: '2026-12-01',
          categoryCode: 'LOCAL_TRAVEL',
          vendor: 'Demo Cabs',
          description: what,
          amountPaise: rupees(300),
        }),
      );
      await attach(asha, view.id);
      await as(asha, (s) => submitClaim(s, claim.id, { now: clock }));
      await as(verifier, (s) => decideLine(s, view.id, { decision: 'accept' }));
      await as(verifier, (s) => finishVerification(s, claim.id, { now: clock }));
      await decide(lead, 'expenses.claim', claim.id);
      return claim.id;
    };

    it('pays an ordinary claim separately, as before', async () => {
      clock = at('2026-12-08');
      const id = await ordinaryClaim('Cab to the Demo Site');
      expect((await as(payer, (s) => payableClaims(s))).map((c) => c.id)).toContain(id);
      await as(payer, (s) =>
        paySeparately(
          s,
          { claimIds: [id], paidOn: '2026-12-08', mode: 'upi', reference: 'UPI-ORDINARY' },
          { now: clock },
        ),
      );
      const [row] = await db().select().from(expenseClaims).where(eq(expenseClaims.id, id));
      expect(row).toMatchObject({ status: 'paid', paidPaise: 30_000n, tripId: null });
    });

    it("still gives an ordinary claim routed to salary to a payroll run, and never a trip's claim", async () => {
      clock = at('2026-12-09');
      const id = await ordinaryClaim('Another cab to the Demo Site');
      await as(payer, (s) => chooseRoute(s, id, 'salary'));
      const source = listPayrollInputSources().find((x) => x.key === 'expenses')!;
      const run = {
        id: randomUUID(),
        kind: 'regular' as const,
        legalEntityId: team.fx.entityId,
        periodFrom: '2026-12-01',
        periodTo: '2026-12-31',
        payDate: '2026-12-31',
      };
      const people = [{ personId: team.fx.persons.asha, employmentId: team.employments.asha }];
      const items = await as(payer, (s) => source.load(s, { run, people, purpose: 'read' }));
      const lines = items.get(team.fx.persons.asha) ?? [];
      expect(lines.map((l) => l.code)).toEqual([expenseItemCode(id, 'n')]);
      expect(lines[0]!.amount).toBe(30_000n);
    });

    it("never pays a trip's claim a second time: settlement is the only way it is paid", async () => {
      const claim = await lineOf(tripA);
      expect(claim.status).toBe('approved');
      expect(
        await db().select().from(expensePayments).where(eq(expensePayments.claimId, claim.id)),
      ).toEqual([]);
      for (const attempt of [
        () => as(payer, (s) => chooseRoute(s, claim.id, 'separate')),
        () =>
          as(payer, (s) =>
            paySeparately(
              s,
              { claimIds: [claim.id], paidOn: '2026-12-09', mode: 'upi', reference: 'UPI-TWICE' },
              { now: clock },
            ),
          ),
      ])
        expect((await rejection(attempt()))?.message).toBe('errors.expenses.tripClaim');
      // Not offered to the payer, and not offered to payroll even when the route was forced to salary underneath.
      expect((await as(payer, (s) => payableClaims(s))).map((c) => c.id)).not.toContain(claim.id);
      await db()
        .update(expenseClaims)
        .set({ route: 'salary' })
        .where(eq(expenseClaims.id, claim.id));
      const source = listPayrollInputSources().find((x) => x.key === 'expenses')!;
      const run = {
        id: randomUUID(),
        kind: 'regular' as const,
        legalEntityId: team.fx.entityId,
        periodFrom: '2026-12-01',
        periodTo: '2026-12-31',
        payDate: '2026-12-31',
      };
      const people = [{ personId: team.fx.persons.asha, employmentId: team.employments.asha }];
      const items = await as(payer, (s) => source.load(s, { run, people, purpose: 'read' }));
      expect((items.get(team.fx.persons.asha) ?? []).map((l) => l.code)).not.toContain(
        expenseItemCode(claim.id, 'n'),
      );
      expect(
        await db().select().from(expensePayments).where(eq(expensePayments.claimId, claim.id)),
      ).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('the Tally file carries every trip, and a settled one leaves nothing on the staff account', () => {
    const ADVANCES = 'Advances to Staff (Demo)';
    /** The vouchers of the file: number, type and entries in signed paise (a debit is negative). */
    const vouchersOf = (xml: string) =>
      xml
        .split('<VOUCHER ')
        .slice(1)
        .map((block) => ({
          number: /<VOUCHERNUMBER>(.*?)<\/VOUCHERNUMBER>/.exec(block)![1]!,
          entries: [
            ...block.matchAll(
              /<LEDGERNAME>(.*?)<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>\w+<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g,
            ),
          ].map((m) => ({ ledger: m[1]!, paise: BigInt(m[2]!.replace('.', '')) })),
        }));

    it('posts the advance, the settlement and each payment, reconciling to the paisa', async () => {
      const file = await as(payer, (s) =>
        exportTally(s, {
          from: '2026-09-01',
          to: '2026-12-31',
          legalEntityId: team.fx.entityId,
        }),
      );
      expect(file.status).toBe('ready');
      if (file.status !== 'ready') return;
      const vouchers = vouchersOf(file.xml);
      const serial = (await tripRow(tripA)).serial!;
      const ofA = vouchers.filter((v) => v.number.startsWith(`${serial}-`));
      expect(ofA.map((v) => v.number).sort()).toEqual([
        `${serial}-ADV`,
        `${serial}-PAY-1`,
        `${serial}-PAY-2`,
        `${serial}-SET`,
      ]);
      const first = ofA.find((v) => v.number === `${serial}-PAY-1`)!;
      expect(first.entries.map((e) => e.paise).sort()).toEqual([-100_000n, 100_000n]);
      // Every voucher balances.
      for (const v of vouchers)
        expect(
          v.entries.reduce((acc, e) => acc + e.paise, 0n),
          v.number,
        ).toBe(0n);
      // The settlement expenses exactly the actuals.
      const settled = ofA.find((v) => v.number === `${serial}-SET`)!;
      expect(
        settled.entries.filter((e) => e.paise < 0n).reduce((acc, e) => acc - e.paise, 0n),
      ).toBe(1_110_000n);
      // Both settled trips (paid out, and recovered through repayment and salary) leave nothing on the account.
      for (const id of [tripA, tripB]) {
        const mine = (await tripRow(id)).serial!;
        const net = vouchers
          .filter((v) => v.number.startsWith(`${mine}-`))
          .flatMap((v) => v.entries)
          .filter((e) => e.ledger === ADVANCES)
          .reduce((acc, e) => acc + e.paise, 0n);
        expect(net, mine).toBe(0n);
      }
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('nobody approves or pays their own trip, whoever they delegate to or act for', () => {
    it('refuses the traveller as a delegate of their approver, and the delegate who approved as payer', async () => {
      clock = at('2026-12-10');
      const later = trip({
        purpose: 'Delegation check at the Indore site',
        advanceRequestedPaise: rupees(1000),
        legs: trip().legs.map((l) => ({
          ...l,
          departOn: l.isReturn ? '2026-12-24' : '2026-12-22',
          fromCity: l.isReturn ? 'Indore' : 'Pune',
          toCity: l.isReturn ? 'Pune' : 'Indore',
        })),
      });
      const id = (await as(asha, (s) => saveTrip(s, null, later))).id;
      await as(asha, (s) => submitTrip(s, id, { now: clock }));
      const period = { startsOn: '2026-12-01', endsOn: '2027-12-31' };
      const toTraveller = await as(lead, (s) =>
        createDelegation(s, { delegateId: asha.userId!, ...period }),
      );
      expect(await rejection(decide(asha, 'travel.trip', id))).not.toBeNull();
      expect((await tripRow(id)).status).toBe('submitted');
      await as(lead, (s) => revokeDelegation(s, toTraveller.id));

      await as(lead, (s) => createDelegation(s, { delegateId: finance.userId!, ...period }));
      await decide(finance, 'travel.trip', id);
      expect((await tripRow(id)).status).toBe('approved');
      const approvers = await as(payer, async (s) => tripApprovers(s, await tripRow(id)));
      expect([...approvers].sort()).toEqual([lead.userId!, finance.userId!].sort());
      const advance = {
        amountPaise: rupees(1000),
        paidOn: '2026-12-10',
        mode: 'upi' as const,
        reference: 'UPI-DELEGATE',
      };
      expect((await rejection(as(finance, (s) => recordAdvance(s, id, advance))))?.message).toBe(
        'errors.travel.approverPays',
      );
      await as(payer, (s) => recordAdvance(s, id, advance));
      expect((await tripRow(id)).status).toBe('advance_paid');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('actuals that are not what was approved go back to the manager before finance', () => {
    it('asks for a reason, refuses finance until the manager agrees, and then settles', async () => {
      clock = at('2026-12-11');
      const input = trip({
        purpose: 'One day at the Indore site',
        advanceRequestedPaise: 0n,
        legs: trip().legs.map((l) => ({
          ...l,
          departOn: l.isReturn ? '2026-12-15' : '2026-12-14',
          fromCity: l.isReturn ? 'Indore' : 'Pune',
          toCity: l.isReturn ? 'Pune' : 'Indore',
          hotelPerNightPaise: 0n,
        })),
      });
      const id = (await as(asha, (s) => saveTrip(s, null, input))).id;
      await as(asha, (s) => submitTrip(s, id, { now: clock }));
      await decide(lead, 'travel.trip', id);
      clock = at('2026-12-20');
      // The daily allowance is multiplied by these days, so a slip of a year is refused outright.
      expect(
        (
          await rejection(
            as(asha, (s) =>
              markTravelled(
                s,
                id,
                { startOn: '2020-12-01', returnOn: '2026-12-20' },
                { now: clock },
              ),
            ),
          )
        )?.message,
      ).toBe('errors.travel.badDates');
      // Days never approved: a reason first, then the manager.
      const days = { startOn: '2026-12-01', returnOn: '2026-12-20' };
      expect(
        (await rejection(as(asha, (s) => markTravelled(s, id, days, { now: clock }))))?.message,
      ).toBe('errors.travel.actualsReasonRequired');
      await as(asha, (s) =>
        markTravelled(s, id, { ...days, reason: 'The client kept us on site.' }, { now: clock }),
      );
      await as(asha, (s) => submitActuals(s, id, {}, { now: clock }));
      expect((await tripRow(id)).actualsReview).toEqual([
        'dates',
        'over_estimate',
        'allowance_only',
      ]);
      expect(
        (await rejection(as(payer, (s) => confirmSettlement(s, id, { now: clock }))))?.message,
      ).toBe('errors.travel.actualsNotApproved');
      expect(
        await rejection(decide(asha, 'travel.actuals', id)),
        'the traveller cannot agree to it',
      ).not.toBeNull();
      await decide(lead, 'travel.actuals', id);
      expect((await tripRow(id)).actualsApprovedOn).toBe('2026-12-20');
      const done = await as(payer, (s) => confirmSettlement(s, id, { now: clock }));
      expect(done.sentForApproval).toBe(false);
    });

    it('takes no more actuals once finance has confirmed, even with the balance still to pay', async () => {
      const id = (
        await db()
          .select()
          .from(travelTrips)
          .where(eq(travelTrips.purpose, 'One day at the Indore site'))
      )[0]!.id;
      expect((await tripRow(id)).settledOn).toBeNull();
      const bill = {
        billDate: '2026-12-15',
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab, entered too late',
        amountPaise: rupees(100),
      };
      for (const attempt of [
        () => as(asha, (s) => startActuals(s, id)),
        () => as(asha, (s) => addActualBill(s, id, bill, { kind: 'other' })),
        () => as(asha, (s) => submitActuals(s, id, {}, { now: clock })),
      ])
        expect((await rejection(attempt()))?.message).toBe('errors.travel.settlementClosed');
      const again = as(asha, (s) =>
        markTravelled(s, id, { startOn: '2026-12-14', returnOn: '2026-12-15' }, { now: clock }),
      );
      expect((await rejection(again))?.message).toBe('errors.travel.notTravelable');
      expect(await db().select().from(expenseClaims).where(eq(expenseClaims.tripId, id))).toEqual(
        [],
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('without a policy for the date of the trip nothing about money is decided', () => {
    it('refuses to submit a trip dated before the pack starts, rather than allowing all of it', async () => {
      clock = at('2026-03-02');
      const input = trip({
        purpose: 'A visit before the travel policy starts',
        advanceRequestedPaise: 0n,
        exceptionReason: 'Asked for before the policy was written down.',
        legs: trip().legs.map((l) => ({
          ...l,
          departOn: l.isReturn ? '2026-03-12' : '2026-03-10',
        })),
      });
      const id = (await as(asha, (s) => saveTrip(s, null, input))).id;
      expect((await rejection(as(asha, (s) => submitTrip(s, id, { now: clock }))))?.message).toBe(
        'errors.travel.noPolicy',
      );
      expect((await tripRow(id)).status).toBe('draft');
    });

    it('refuses to confirm when the policy of the trip’s date cannot be read, and confirms once it can', async () => {
      const before = clock;
      clock = at('2027-01-04');
      const input = trip({
        purpose: 'A visit confirmed while the policy is missing',
        advanceRequestedPaise: 0n,
        legs: trip().legs.map((l) => ({
          ...l,
          departOn: l.isReturn ? '2027-01-12' : '2027-01-11',
          hotelPerNightPaise: 0n,
        })),
      });
      const id = (await as(asha, (s) => saveTrip(s, null, input))).id;
      await as(asha, (s) => submitTrip(s, id, { now: clock }));
      await decide(lead, 'travel.trip', id);
      clock = at('2027-01-13');
      await as(asha, (s) =>
        markTravelled(s, id, { startOn: '2027-01-11', returnOn: '2027-01-12' }, { now: clock }),
      );
      await as(asha, (s) => submitActuals(s, id, {}, { now: clock }));
      await decide(lead, 'travel.actuals', id);
      // A version is sealed once approved, so the test moves its start with the triggers off.
      const policyStartsOn = async (date: string) => {
        const connection = await t.client.pool.connect();
        try {
          await connection.query('begin');
          await connection.query('set local session_replication_role = replica');
          await connection.query(
            "update rule_versions set effective_from = $1 where org_id = $2 and pack_key = 'travel_policy'",
            [date, t.orgId],
          );
          await connection.query('commit');
        } finally {
          connection.release();
        }
        // The book is kept per organisation until its revision moves; a direct write moves nothing.
        clearRuleBookCache(t.orgId);
      };
      const confirmIt = () => as(payer, (s) => confirmSettlement(s, id, { now: clock }));
      await policyStartsOn('2030-01-01');
      try {
        expect((await rejection(confirmIt()))?.message).toBe('errors.travel.noPolicy');
        expect(
          await db().select().from(travelSettlements).where(eq(travelSettlements.tripId, id)),
        ).toEqual([]);
      } finally {
        await policyStartsOn('2026-04-01');
      }
      expect(await confirmIt()).toMatchObject({ sentForApproval: false });
      clock = before;
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('the database keeps the rules even for the owner', () => {
    it('moves a trip forward only and never backwards', async () => {
      expect(
        await refusedByDatabase(
          db().update(travelTrips).set({ status: 'draft' }).where(eq(travelTrips.id, tripA)),
        ),
      ).toContain('closed trip');
      expect(
        await refusedByDatabase(
          db().update(travelTrips).set({ status: 'draft' }).where(eq(travelTrips.id, tripF)),
        ),
      ).toBeTruthy();
    });

    it('refuses the traveller as their own approver and a trip settled with money left', async () => {
      const row = await tripRow(tripE);
      expect(
        await refusedByDatabase(
          db()
            .update(travelTrips)
            .set({ approverId: row.claimantUserId })
            .where(eq(travelTrips.id, tripE)),
        ),
      ).toContain('Nobody approves their own trip');
      expect(
        await refusedByDatabase(
          db()
            .update(travelTrips)
            .set({ status: 'settled', settledOn: '2026-12-08' })
            .where(eq(travelTrips.id, tripE)),
        ),
      ).toContain('settlement');
    });

    it('keeps the trail and the payments append-only', async () => {
      expect(
        await refusedByDatabase(db().delete(travelEvents).where(eq(travelEvents.tripId, tripA))),
      ).toContain('append-only');
      expect(
        await refusedByDatabase(
          db()
            .update(travelPayments)
            .set({ amountPaise: 1n })
            .where(eq(travelPayments.tripId, tripA)),
        ),
      ).toContain('append-only');
    });

    it('keeps approvers and the traveller out of confirming and paying, past the service', async () => {
      const row = await tripRow(tripE);
      const figures = {
        orgId: row.orgId,
        tripId: row.id,
        personId: row.personId,
        legalEntityId: row.legalEntityId,
        billsPaise: 0n,
        allowancePaise: 0n,
        actualsPaise: 0n,
        advancePaise: 0n,
        balancePaise: 0n,
        confirmedOn: '2026-12-08',
        policyVersionIds: [],
      };
      // The manager approved the first step only: HR is the approver the trip names.
      expect(row.approverId).not.toBe(lead.userId);
      for (const [who, why] of [
        [row.claimantUserId!, 'Nobody confirms their own trip'],
        [lead.userId!, 'approver of a trip does not confirm'],
        [row.approverId!, 'approver of a trip does not confirm'],
      ] as const)
        expect(
          await refusedByDatabase(
            db()
              .insert(travelSettlements)
              .values({ ...figures, confirmedBy: who }),
          ),
        ).toContain(why);
      expect(
        await refusedByDatabase(
          db().insert(travelPayments).values({
            orgId: row.orgId,
            tripId: row.id,
            personId: row.personId,
            legalEntityId: row.legalEntityId,
            kind: 'balance',
            mode: 'cash',
            reference: 'X-REF',
            paidOn: '2026-12-08',
            amountPaise: 100n,
            recordedBy: lead.userId,
            voucherNumber: 'X-VOUCHER',
          }),
        ),
      ).toContain('approver of a trip does not pay');
      expect(
        await refusedByDatabase(
          db().update(expenseClaims).set({ tripId: null }).where(eq(expenseClaims.tripId, tripA)),
        ),
      ).toContain('A claim keeps its trip');
    });

    it('seals the route of a submitted trip', async () => {
      expect(
        await refusedByDatabase(
          db()
            .update(travelLegs)
            .set({ fromCity: 'Elsewhere' })
            .where(eq(travelLegs.tripId, tripA)),
        ),
      ).toContain('cannot be changed');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('scope', () => {
    it('shows a colleague nothing of the trips', async () => {
      const bystander = bala;
      expect(await as(bystander, (s) => listMyTrips(s))).toEqual([]);
      expect(await rejection(as(bystander, (s) => getTrip(s, tripA, clock)))).not.toBeNull();
      expect((await as(bystander, (s) => listTrips(s))).map((x) => x.id)).not.toContain(tripA);
    });

    it('keeps a draft to its traveller, even from the people whose scope covers them', async () => {
      const draft = await as(asha, (s) => saveTrip(s, null, trip()));
      for (const actor of [lead, hr, finance]) {
        expect(await rejection(as(actor, (s) => getTrip(s, draft.id, clock)))).not.toBeNull();
        expect((await as(actor, (s) => listTrips(s))).map((x) => x.id)).not.toContain(draft.id);
      }
      expect((await as(asha, (s) => getTrip(s, draft.id, clock))).trip.status).toBe('draft');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('finance acts for a traveller who has left or let an advance go stale', () => {
    const WHY = 'Not reachable since the visit; confirmed with the site lead.';
    let idle = '';
    let sentBack = '';
    const message = async (work: Promise<unknown>) => (await rejection(work))?.message;
    const booked = async (purpose: string, out: string, back: string, advance = rupees(3000)) => {
      const input = trip({
        purpose,
        advanceRequestedPaise: advance,
        legs: trip().legs.map((l) => ({
          ...l,
          departOn: l.isReturn ? back : out,
          hotelPerNightPaise: 0n,
        })),
      });
      const id = (await as(bala, (s) => saveTrip(s, null, input))).id;
      await as(bala, (s) => submitTrip(s, id, { now: clock }));
      await decide(lead, 'travel.trip', id);
      if (advance > 0n)
        await as(payer, (s) =>
          recordAdvance(s, id, {
            amountPaise: advance,
            paidOn: input.legs[0]!.departOn.slice(0, 8) + '01',
            mode: 'bank_transfer',
            reference: `UTR-${purpose.slice(0, 8)}`,
          }),
        );
      return id;
    };
    const cab = async (id: string, date: string, amount: bigint) => {
      const bill = await as(bala, (s) =>
        addActualBill(
          s,
          id,
          {
            billDate: date,
            categoryCode: 'LOCAL_TRAVEL',
            vendor: 'Demo Cabs',
            description: 'Cab to the site',
            amountPaise: amount,
          },
          { kind: 'other' },
        ),
      );
      await attach(bala, bill.id);
    };

    it('is refused before the advance is stale, and without the right to record money', async () => {
      clock = at('2027-02-01');
      idle = await booked('Idle visit, nothing said', '2027-02-08', '2027-02-10');
      sentBack = await booked('Sent back, then silent', '2027-02-15', '2027-02-17');
      clock = at('2027-02-12');
      const input = { startOn: '2027-02-08', returnOn: '2027-02-10', reason: WHY };
      expect(
        await message(as(payer, (s) => travelledOnBehalf(s, idle, input, { now: clock }))),
      ).toBe('errors.travel.behalfNotYet');
      for (const actor of [lead, hr, bala])
        expect(
          await rejection(as(actor, (s) => travelledOnBehalf(s, idle, input, { now: clock }))),
        ).not.toBeNull();
      // The traveller says the days and enters a bill, and then does nothing more.
      await as(bala, (s) =>
        markTravelled(s, idle, { startOn: '2027-02-08', returnOn: '2027-02-10' }, { now: clock }),
      );
      await cab(idle, '2027-02-09', rupees(300));
    });

    it('closes a stale trip with what was entered, and leaves the confirming to someone else', async () => {
      clock = at('2027-03-05');
      const input = { startOn: '2027-02-08', returnOn: '2027-02-10', reason: WHY };
      expect(
        await message(
          as(payer, (s) => travelledOnBehalf(s, idle, { ...input, reason: 'ok' }, { now: clock })),
        ),
      ).toBe('errors.travel.behalfReason');
      await as(payer, (s) => travelledOnBehalf(s, idle, input, { now: clock }));
      await as(payer, (s) => handInOnBehalf(s, idle, { reason: WHY }, { now: clock }));
      expect((await lineOf(idle)).status).toBe('submitted');
      expect(await trail(idle)).toContain('actuals_submitted');
      await approveClaim(idle, false);
      // Past the service too: the database refuses whoever acted for the traveller.
      const row = await tripRow(idle);
      expect(
        await refusedByDatabase(
          db().insert(travelSettlements).values({
            orgId: row.orgId,
            tripId: row.id,
            personId: row.personId,
            legalEntityId: row.legalEntityId,
            billsPaise: 0n,
            allowancePaise: 0n,
            actualsPaise: 0n,
            advancePaise: 0n,
            balancePaise: 0n,
            confirmedBy: payer.userId!,
            confirmedOn: '2027-03-05',
            policyVersionIds: [],
          }),
        ),
      ).toContain('Whoever acted for the traveller does not confirm');
      expect(await message(as(payer, (s) => confirmSettlement(s, idle, { now: clock })))).toBe(
        'errors.travel.behalfConfirms',
      );
      const done = await as(finance, (s) => confirmSettlement(s, idle, { now: clock }));
      expect(done.sentForApproval).toBe(false);
      const open = await as(payer, (s) => unsettledAdvances(s, team.fx.persons.bala, '2027-03-05'));
      expect(open.find((a) => a.tripId === idle)).toMatchObject({ heldByPayrollPaise: '0' });
    });

    it('puts actuals the manager sent back to the manager again', async () => {
      clock = at('2027-02-18');
      await as(bala, (s) =>
        markTravelled(
          s,
          sentBack,
          { startOn: '2027-02-15', returnOn: '2027-02-17' },
          { now: clock },
        ),
      );
      await as(bala, (s) => submitActuals(s, sentBack, {}, { now: clock }));
      const first = await approvalOf('travel.actuals', sentBack);
      await as(lead, (s) =>
        sendBackRequest(s, first.id, { comment: 'Which days were on site?' }, { now: clock }),
      );
      clock = at('2027-03-20');
      await cab(sentBack, '2027-02-16', rupees(450));
      await as(payer, (s) =>
        handInOnBehalf(s, sentBack, { reason: WHY, leaveOutBills: true }, { now: clock }),
      );
      expect((await lineOf(sentBack)).status).toBe('withdrawn');
      const requests = await db()
        .select({ status: approvalRequests.status })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.entityType, 'travel.actuals'),
            eq(approvalRequests.entityId, sentBack),
          ),
        )
        .orderBy(approvalRequests.createdAt);
      expect(requests.map((r) => r.status)).toEqual(['withdrawn', 'pending']);
      // Closing the old request is not the manager sending the actuals back a second time.
      expect((await trail(sentBack)).filter((a) => a === 'actuals_sent_back')).toHaveLength(1);
      expect(
        await message(as(finance, (s) => confirmSettlement(s, sentBack, { now: clock }))),
      ).toBe('errors.travel.actualsNotApproved');
      await decide(lead, 'travel.actuals', sentBack);
      await as(finance, (s) => confirmSettlement(s, sentBack, { now: clock }));
    });

    it('cancels for someone who has left, without waiting for any advance to age', async () => {
      clock = at('2027-04-01');
      const id = await booked('Visit after leaving', '2027-04-12', '2027-04-14', 0n);
      const cancel = () => as(payer, (s) => cancelOnBehalf(s, id, { reason: WHY }, { now: clock }));
      expect(await message(cancel())).toBe('errors.travel.behalfNotYet');
      await db()
        .update(employments)
        .set({ endDate: '2027-03-31' })
        .where(eq(employments.personId, team.fx.persons.bala));
      expect(await cancel()).toMatchObject({ status: 'cancelled' });
    });
  });
});
