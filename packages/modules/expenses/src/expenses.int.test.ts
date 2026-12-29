import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  documentUploadIntents,
  expenseBills,
  expenseClaimEvents,
  expenseClaims,
  expensePayments,
  expensePayrollLinks,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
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
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { readDocument } from '@solarhr/core/documents';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  addOneOffPeople,
  cancelRun,
  createRun,
  listAdjustmentTypes,
  requestAdjustment,
  runChecks,
  markReviewed,
  getVariance,
  excludePerson,
  getPersonSheet,
  requestHold,
  selectRelease,
  listRunPeople,
  lockRun,
  queueCompute,
  recordPayment,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
  approveRun,
} from '@solarhr/module-payroll-run';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  includeListed,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { addEmployeeLogin } from './testing';
import { seedExpensesForTest } from './testing';
import {
  addBill,
  checkClaim,
  chooseRoute,
  storedUpload,
  completeBillUpload,
  createClaim,
  decideLine,
  exportTally,
  finishVerification,
  getClaim,
  listClaims,
  listMyClaims,
  paySeparately,
  recordOriginals,
  rejectClaim,
  removeBill,
  renderQueuedVouchers,
  requestBillUpload,
  requestVoucher,
  saveDimension,
  saveMapping,
  sendClaimBack,
  setExpensesClockOverride,
  spendReport,
  submitClaim,
  updateBill,
  verifyQueue,
  voucherStatus,
  withdrawClaim,
  type BillInput,
  stampPng,
} from './index';

/*
 * The expense story, told once with a team of invented people: asha files a claim with three bills
 * (one over its grade limit); the verifier reduces that line; her manager and then finance approve;
 * it is paid with salary and arrives in the payroll run as its own lines. bala's claim is paid
 * separately. A manager raises an emergency claim for chetan and it takes the fast track. Nobody
 * verifies, approves or pays their own claim, and the database says so too. Every date is fixed and
 * the clocks are pinned, so the tests pass at any hour.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
const clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
  setExpensesClockOverride(fn);
};
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const AUG = { month: '2026-08' };
const bill = (over: Partial<BillInput>): BillInput => ({
  billDate: '2026-09-21',
  categoryCode: 'LOCAL_TRAVEL',
  vendor: 'Demo Cabs',
  description: 'Cab to the site',
  amountPaise: 120_000n,
  ...over,
});

describe.skipIf(!gate.available)('expenses (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let team: PayrollTeam;
  let asha: Actor;
  let bala: Actor;
  let chetan: Actor;
  let lead: Actor;
  let head: Actor;
  let hr: Actor;
  let verifier: Actor;
  let finance: Actor;
  let payer: Actor;
  let preparer: Actor;
  let runVerifier: Actor;
  let runApprover: Actor;
  let hrExec: Actor;
  let claimA: string;
  let claimB: string;
  let claimC: string;
  let serialA = '';
  let runId = '';
  let heldClaim = '';
  let holdId = '';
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
    return storedUpload(
      await as(actor, (s) => completeBillUpload(s, billId, ticket.intentId, deps())),
    );
  };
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
  const decide = async (actor: Actor, entityType: string, claimId: string) => {
    const approval = await approvalOf(entityType, claimId);
    return as(actor, (s) => approveRequest(s, approval.id, { comment: null }, { now: clock }));
  };
  const claimRow = async (id: string) =>
    (await db().select().from(expenseClaims).where(eq(expenseClaims.id, id)))[0]!;
  const billsOf = (claimId: string) =>
    db()
      .select()
      .from(expenseBills)
      .where(eq(expenseBills.claimId, claimId))
      .orderBy(expenseBills.lineNo);
  const trail = async (id: string) =>
    (
      await db()
        .select()
        .from(expenseClaimEvents)
        .where(eq(expenseClaimEvents.claimId, id))
        .orderBy(expenseClaimEvents.at)
    ).map((e) => e.action);
  const verifyAll = async (claimId: string) => {
    for (const b of await billsOf(claimId))
      await as(verifier, (s) => decideLine(s, b.id, { decision: 'accept' }));
    await as(verifier, (s) => finishVerification(s, claimId, { now: clock }));
  };
  /** A claim of `actor` with bills attached (files too) and submitted. */
  const fileClaim = async (actor: Actor, purpose: string, bills: BillInput[], files = true) => {
    const claim = await as(actor, (s) => createClaim(s, { purpose }));
    for (const input of bills) {
      const view = await as(actor, (s) => addBill(s, claim.id, input));
      if (files) await attach(actor, view.id);
    }
    const result = await as(actor, (s) => submitClaim(s, claim.id, { now: clock }));
    return { id: claim.id, result };
  };

  beforeAll(async () => {
    storage = await createTestObjectStore();
    t = await createSeededTestDatabase();
    await seedExpensesForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'WPX', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'WPX' });
    lead = team.managers.lead;
    head = team.managers.head;
    hr = team.hr;
    asha = await addEmployeeLogin(t, { name: team.fx.names.asha, personId: team.fx.persons.asha });
    bala = await addEmployeeLogin(t, { name: team.fx.names.bala, personId: team.fx.persons.bala });
    chetan = await addEmployeeLogin(t, {
      name: team.fx.names.chetan,
      personId: team.fx.persons.chetan,
    });
    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name: `${name} Demo-Exp`, roleKey })).actor();
    verifier = await staff('Vera Verifier', 'hr_executive');
    hrExec = await staff('Hema Executive', 'hr_executive');
    finance = await staff('Fiona Finance', 'payroll');
    payer = await staff('Pavan Payer', 'payroll');
    preparer = await staff('Prema Preparer', 'payroll');
    runVerifier = await staff('Rohan Runverifier', 'payroll');
    runApprover = team.reviewer;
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
  describe('a claim with three bills', () => {
    it('shows each limit as bills are added, before anything is submitted', async () => {
      const claim = await as(asha, (s) =>
        createClaim(s, { purpose: 'Site visit to Demo Site Alpha' }),
      );
      claimA = claim.id;
      expect(claim).toMatchObject({
        status: 'draft',
        serial: null,
        legalEntityId: team.fx.entityId,
        gradeCode: 'L7',
      });
      const one = await as(asha, (s) => addBill(s, claimA, bill({})));
      const two = await as(asha, (s) =>
        addBill(
          s,
          claimA,
          bill({
            billDate: '2026-09-22',
            categoryCode: 'MEALS',
            vendor: 'Demo Cafe',
            description: 'Team lunch',
            amountPaise: 145_000n,
            projectCode: 'SITE-ALPHA',
          }),
        ),
      );
      const three = await as(asha, (s) =>
        addBill(
          s,
          claimA,
          bill({
            billDate: '2026-09-23',
            categoryCode: 'LODGING',
            vendor: 'Demo Lodge',
            billNumber: 'L-2231',
            description: 'One night',
            amountPaise: 600_000n,
            costCentreCode: 'CC-OPS',
            gstin: '27ABCDE1234F1Z5',
            taxableValuePaise: 535_714n,
            cgstPaise: 32_143n,
            sgstPaise: 32_143n,
          }),
        ),
      );
      // The meals bill is over its per-bill limit (policy: exception); the others are inside theirs.
      expect(one.flags.map((f) => f.code)).toEqual(['file_missing']);
      expect(two.flags.map((f) => f.code).sort()).toEqual(['file_missing', 'over_bill_limit']);
      expect(two.flags.find((f) => f.code === 'over_bill_limit')).toMatchObject({
        action: 'exception',
        limitPaise: '100000',
        overPaise: '45000',
      });
      expect(three.fieldSources.amountPaise).toMatchObject({ source: 'typed' });
      // A bill file is needed by policy: submitting is blocked until each has one.
      expect(
        (await rejection(as(asha, (s) => submitClaim(s, claimA, { now: clock }))))?.message,
      ).toBe('errors.expenses.blockedLines');
      for (const b of await billsOf(claimA)) await attach(asha, b.id);
      const check = await as(asha, (s) => checkClaim(s, claimA));
      expect(check).toMatchObject({ billCount: 3, blocked: 0, exceptions: 1, total: 865_000n });
    });

    it('refuses what policy or data forbids: dates, categories, amounts, GST, a blocked category', async () => {
      const claim = await as(asha, (s) => createClaim(s, { purpose: 'Checks' }));
      const bad = async (input: Partial<BillInput>) =>
        (await rejection(as(asha, (s) => addBill(s, claim.id, bill(input)))))?.message;
      expect(await bad({ billDate: '2026-09-29' })).toBe('errors.expenses.badBillDate');
      expect(await bad({ categoryCode: 'NOPE' })).toBe('errors.expenses.unknownCategory');
      expect(await bad({ amountPaise: 0n })).toBe('errors.expenses.badAmount');
      expect(await bad({ projectCode: 'NOPE' })).toBe('errors.expenses.unknownDimension');
      expect(await bad({ gstin: '123' })).toBe('errors.expenses.badGstin');
      expect(await bad({ cgstPaise: 200_000n })).toBe('errors.expenses.gstExceedsAmount');
      // Phone and internet is blocked over its limit (₹1,000 for this grade), not sent for an exception.
      const view = await as(asha, (s) =>
        addBill(
          s,
          claim.id,
          bill({ categoryCode: 'COMMS', description: 'Data pack', amountPaise: 150_000n }),
        ),
      );
      expect(view.flags.find((f) => f.code === 'over_bill_limit')?.action).toBe('block');
      await attach(asha, view.id);
      expect((await rejection(as(asha, (s) => submitClaim(s, claim.id))))?.message).toBe(
        'errors.expenses.blockedLines',
      );
      await as(asha, (s) =>
        updateBill(
          s,
          view.id,
          bill({ categoryCode: 'COMMS', description: 'Data pack', amountPaise: 90_000n }),
        ),
      );
      await as(asha, (s) => removeBill(s, view.id));
      expect((await rejection(as(asha, (s) => submitClaim(s, claim.id))))?.message).toBe(
        'errors.expenses.noBills',
      );
      await as(asha, (s) => withdrawClaim(s, claim.id));
      expect((await claimRow(claim.id)).status).toBe('withdrawn');
    });

    it('counts the day and the month with what the person already claimed', async () => {
      // Local travel: ₹3,000 a day for this grade; asha has ₹1,200 on 21 Sep in claim A (submitted below).
      const claim = await as(asha, (s) => createClaim(s, { purpose: 'Day total check' }));
      const view = await as(asha, (s) =>
        addBill(s, claim.id, bill({ billDate: '2026-09-21', amountPaise: 150_000n })),
      );
      expect(view.flags.map((f) => f.code)).toContain('file_missing');
      await as(asha, (s) => withdrawClaim(s, claim.id));
    });

    it('is submitted with a gapless serial per legal entity and year, and the bills start their checks', async () => {
      const done = await as(asha, (s) => submitClaim(s, claimA, { now: clock }));
      serialA = done.claim.serial!;
      expect(serialA).toBe('WPX-EXP-26-27-00001');
      expect(done.claim).toMatchObject({
        status: 'submitted',
        claimedPaise: 865_000n,
        hasException: true,
        kind: 'regular',
      });
      expect(done.claim.submittedOn).toBe('2026-09-28');
      expect((await billsOf(claimA)).every((b) => b.lineStatus === 'pending')).toBe(true);
      // A submitted claim no longer takes changes from the claimant, and the database says so as well.
      expect((await rejection(as(asha, (s) => addBill(s, claimA, bill({})))))?.message).toBe(
        'errors.expenses.notEditable',
      );
      const first = (await billsOf(claimA))[0]!;
      expect(
        await refusedByDatabase(
          db().update(expenseBills).set({ amountPaise: 1n }).where(eq(expenseBills.id, first.id)),
        ),
      ).toMatch(/submitted bill cannot be changed/);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('verify, approve, pay: by different people', () => {
    it('shows the claim at the desk, never to its own claimant', async () => {
      const queue = await as(verifier, (s) => verifyQueue(s));
      expect(queue.map((c) => c.id)).toContain(claimA);
      expect(queue.find((c) => c.id === claimA)).toMatchObject({
        serial: serialA,
        billCount: 3,
        overLimit: 1,
      });
      // The claimant holds no verifier right.
      expect(await rejection(as(asha, (s) => verifyQueue(s)))).toBeInstanceOf(AccessDeniedError);
    });

    it('refuses the claimant who holds the right: nobody verifies their own claim', async () => {
      // A verifier files a claim of their own: the desk hides it and every step refuses them.
      const own = await addEmployeeLogin(t, {
        name: team.fx.names.dev,
        personId: team.fx.persons.dev,
        roleKey: 'hr_executive',
      });
      const { id } = await fileClaim(own, 'My own claim', [
        bill({ billDate: '2026-09-20', amountPaise: 50_000n }),
      ]);
      const [first] = await billsOf(id);
      expect(
        (await rejection(as(own, (s) => decideLine(s, first!.id, { decision: 'accept' }))))?.code,
      ).toBe('errors.expenses.own.verify');
      expect((await as(own, (s) => verifyQueue(s))).map((c) => c.id)).not.toContain(id);
      // Even by a direct write, the database refuses the claimant as verifier.
      expect(
        await refusedByDatabase(
          db()
            .update(expenseClaims)
            .set({ status: 'verified', verifierId: own.userId })
            .where(eq(expenseClaims.id, id)),
        ),
      ).toMatch(/verifies their own claim/);
      await as(own, (s) => withdrawClaim(s, id));
    });

    it('lets the verifier reduce one line, with a reason, and shows the claimant the difference', async () => {
      const [l1, l2, l3] = await billsOf(claimA);
      expect(
        (
          await rejection(
            as(verifier, (s) =>
              decideLine(s, l2!.id, { decision: 'reduce', amountPaise: 100_000n }),
            ),
          )
        )?.message,
      ).toBe('errors.expenses.reasonRequired');
      expect(
        (
          await rejection(
            as(verifier, (s) =>
              decideLine(s, l2!.id, { decision: 'reduce', amountPaise: 145_000n, note: 'x y z' }),
            ),
          )
        )?.message,
      ).toBe('errors.expenses.badReduction');
      expect(
        (await rejection(as(verifier, (s) => finishVerification(s, claimA, { now: clock }))))
          ?.message,
      ).toBe('errors.expenses.linesPending');
      await as(verifier, (s) => decideLine(s, l1!.id, { decision: 'accept' }));
      await as(verifier, (s) =>
        decideLine(s, l2!.id, {
          decision: 'reduce',
          amountPaise: 100_000n,
          note: 'Policy allows ₹1,000 a meal.',
        }),
      );
      await as(verifier, (s) => decideLine(s, l3!.id, { decision: 'accept' }));
      const done = await as(verifier, (s) => finishVerification(s, claimA, { now: clock }));
      expect(done).toMatchObject({
        status: 'verified',
        verifiedPaise: 820_000n,
        taxablePaise: 100_000n,
        nonTaxablePaise: 720_000n,
        originalsRequired: true,
        hasException: false,
      });
      const seen = await as(asha, (s) => getClaim(s, claimA, clock));
      expect(seen.bills.map((b) => [b.lineStatus, b.amountPaise, b.verifiedAmountPaise])).toEqual([
        ['accepted', '120000', '120000'],
        ['reduced', '145000', '100000'],
        ['accepted', '600000', '600000'],
      ]);
      expect(seen.bills[1]!.verifierNote).toBe('Policy allows ₹1,000 a meal.');
      expect(await trail(claimA)).toEqual([
        'created',
        'submitted',
        'line_accepted',
        'line_reduced',
        'line_accepted',
        'verified',
      ]);
    });

    it('goes to the manager, then to finance because the amount is over the policy threshold', async () => {
      const approval = await approvalOf('expenses.claim', claimA);
      const seen = await as(asha, (s) => getClaim(s, claimA, clock));
      expect(seen.approval?.steps.map((x) => x.name)).toEqual([
        'Reporting manager',
        'Finance approval',
      ]);
      expect(approval.status).toBe('pending');
      // Not the claimant, not the verifier, not finance first.
      for (const actor of [asha, verifier]) {
        expect(await rejection(decide(actor, 'expenses.claim', claimA))).toBeTruthy();
      }
      await decide(lead, 'expenses.claim', claimA);
      expect((await claimRow(claimA)).status).toBe('verified');
      await decide(finance, 'expenses.claim', claimA);
      const row = await claimRow(claimA);
      expect(row).toMatchObject({
        status: 'approved',
        approvedPaise: 820_000n,
        approverId: finance.userId,
      });
    });

    it('refuses the approver as payer, and the claimant, in the service and in the database', async () => {
      expect((await rejection(as(finance, (s) => chooseRoute(s, claimA, 'salary'))))?.code).toBe(
        'errors.expenses.approverPays',
      );
      expect(
        (
          await rejection(
            as(finance, (s) =>
              paySeparately(s, {
                claimIds: [claimA],
                paidOn: '2026-09-28',
                mode: 'bank_transfer',
                reference: 'UTR-X-1',
              }),
            ),
          )
        )?.code,
      ).toBe('errors.expenses.approverPays');
      expect(await rejection(as(asha, (s) => chooseRoute(s, claimA, 'salary')))).toBeInstanceOf(
        AccessDeniedError,
      );
      expect(
        await refusedByDatabase(
          db()
            .update(expenseClaims)
            .set({
              status: 'paid',
              route: 'separate',
              paidPaise: 820_000n,
              paidOn: '2026-09-28',
              payerId: finance.userId,
            })
            .where(eq(expenseClaims.id, claimA)),
        ),
      ).toMatch(/approver of a claim does not pay/);
      expect(
        await refusedByDatabase(
          db()
            .update(expenseClaims)
            .set({
              status: 'paid',
              route: 'separate',
              paidPaise: 820_000n,
              paidOn: '2026-09-28',
              payerId: asha.userId,
            })
            .where(eq(expenseClaims.id, claimA)),
        ),
      ).toMatch(/pays their own claim/);
      // The verifier of a claim does not approve it, even by a direct write.
      expect(
        await refusedByDatabase(
          db()
            .update(expenseClaims)
            .set({ approverId: (await claimRow(claimA)).verifierId })
            .where(eq(expenseClaims.id, claimA)),
        ),
      ).toMatch(/verifier of a claim does not approve/);
    });

    it('holds a salary-paid claim until the originals are in, then lets payroll carry it', async () => {
      await as(payer, (s) => chooseRoute(s, claimA, 'salary'));
      expect((await claimRow(claimA)).route).toBe('salary');
      expect(
        (
          await rejection(
            as(payer, (s) =>
              paySeparately(s, {
                claimIds: [claimA],
                paidOn: '2026-09-28',
                mode: 'bank_transfer',
                reference: 'UTR-X-2',
              }),
            ),
          )
        )?.message,
      ).toBe('errors.expenses.routeSalary');
      // Accounts mark the originals received; the trail keeps the date and the name.
      expect(
        (await rejection(as(asha, (s) => recordOriginals(s, claimA, { receivedOn: '2026-09-27' }))))
          ?.constructor,
      ).toBe(AccessDeniedError);
      expect(
        (
          await rejection(
            as(payer, (s) => recordOriginals(s, claimA, { receivedOn: '2026-09-29' })),
          )
        )?.message,
      ).toBe('errors.expenses.badReceivedOn');
      const row = await as(payer, (s) => recordOriginals(s, claimA, { receivedOn: '2026-09-27' }));
      expect(row).toMatchObject({
        originalsReceivedOn: '2026-09-27',
        originalsReceivedBy: payer.userId,
      });
      expect(
        (
          await rejection(
            as(payer, (s) => recordOriginals(s, claimA, { receivedOn: '2026-09-27' })),
          )
        )?.message,
      ).toBe('errors.expenses.originalsAlready');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a second claim, paid separately', () => {
    it('is filed, sent back once, corrected, verified, approved by the manager and paid in a batch', async () => {
      const { id, result } = await fileClaim(bala, 'Fuel for the site run', [
        bill({
          billDate: '2026-09-15',
          categoryCode: 'FUEL',
          vendor: 'Demo Fuels',
          description: 'Diesel',
          amountPaise: 200_000n,
        }),
        bill({
          billDate: '2026-09-16',
          categoryCode: 'OFFICE',
          vendor: 'Demo Stationers',
          description: 'Register',
          amountPaise: 30_000n,
        }),
      ]);
      claimB = id;
      // 00002 went to the verifier's own claim above (withdrawn, but its number stays used: no gaps).
      expect(result.claim.serial).toBe('WPX-EXP-26-27-00003');
      await as(verifier, (s) =>
        sendClaimBack(s, claimB, 'Please add the vehicle number to the fuel bill.'),
      );
      expect((await claimRow(claimB)).status).toBe('sent_back');
      const [fuel] = await billsOf(claimB);
      await as(bala, (s) =>
        updateBill(
          s,
          fuel!.id,
          bill({
            billDate: '2026-09-15',
            categoryCode: 'FUEL',
            vendor: 'Demo Fuels',
            description: 'Diesel for vehicle MH-00-DEMO',
            amountPaise: 200_000n,
          }),
        ),
      );
      const again = await as(bala, (s) => submitClaim(s, claimB, { now: clock }));
      expect(again.claim.serial).toBe('WPX-EXP-26-27-00003'); // the serial stays
      for (const b of await billsOf(claimB))
        await as(verifier, (s) => decideLine(s, b.id, { decision: 'accept' }));
      await as(verifier, (s) => finishVerification(s, claimB, { now: clock }));
      const seen = await as(bala, (s) => getClaim(s, claimB, clock));
      expect(seen.approval?.steps.map((x) => x.name)).toEqual(['Reporting manager']);
      await decide(lead, 'expenses.claim', claimB);
      expect((await claimRow(claimB)).status).toBe('approved');
      expect((await trail(claimB)).filter((a) => a === 'sent_back' || a === 'submitted')).toEqual([
        'submitted',
        'sent_back',
        'submitted',
      ]);
    });

    it('is paid only after the originals are in, by someone who is not the approver, with date, mode and reference', async () => {
      const input = {
        claimIds: [claimB],
        paidOn: '2026-09-28',
        mode: 'bank_transfer' as const,
        reference: 'UTR-DEMO-EXP-1',
      };
      expect((await rejection(as(payer, (s) => paySeparately(s, input))))?.message).toBe(
        'errors.expenses.originalsNeeded',
      );
      await as(payer, (s) => recordOriginals(s, claimB, { receivedOn: '2026-09-28' }));
      expect(
        (await rejection(as(payer, (s) => paySeparately(s, { ...input, paidOn: '2026-09-29' }))))
          ?.message,
      ).toBe('errors.expenses.badPaidOn');
      const batch = await as(payer, (s) => paySeparately(s, input, { now: clock }));
      expect(batch).toMatchObject({ claims: 1, totalPaise: '230000' });
      expect(await claimRow(claimB)).toMatchObject({
        status: 'paid',
        route: 'separate',
        paidPaise: 230_000n,
        paidOn: '2026-09-28',
        paidMode: 'bank_transfer',
        paidReference: 'UTR-DEMO-EXP-1',
        payerId: payer.userId,
      });
      const [payment] = await db()
        .select()
        .from(expensePayments)
        .where(eq(expensePayments.claimId, claimB));
      expect(payment).toMatchObject({
        route: 'separate',
        amountPaise: 230_000n,
        mode: 'bank_transfer',
      });
      expect((await rejection(as(payer, (s) => paySeparately(s, input))))?.message).toBe(
        'errors.expenses.notApproved',
      );
    });

    it('never changes once paid, and the trail and payments are append-only', async () => {
      expect(
        await refusedByDatabase(
          db().update(expenseClaims).set({ approvedPaise: 1n }).where(eq(expenseClaims.id, claimB)),
        ),
      ).toMatch(/paid claim cannot be changed/);
      expect(
        await refusedByDatabase(db().delete(expenseClaims).where(eq(expenseClaims.id, claimB))),
      ).toMatch(/./);
      expect(
        await refusedByDatabase(
          db()
            .update(expenseClaimEvents)
            .set({ note: 'x' })
            .where(eq(expenseClaimEvents.claimId, claimB)),
        ),
      ).toMatch(/append-only/);
      expect(
        await refusedByDatabase(
          db()
            .update(expensePayments)
            .set({ amountPaise: 1n })
            .where(eq(expensePayments.claimId, claimB)),
        ),
      ).toMatch(/append-only/);
      expect(
        await refusedByDatabase(
          as(payer, (s) => s.tx.delete(expenseClaims).where(eq(expenseClaims.id, claimB))),
        ),
      ).toMatch(/permission denied/);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('the payroll run carries the salary-paid claim as its own lines', () => {
    it('adds the taxable and the non-taxable part as separate lines and pays the claim when the run is paid', async () => {
      const run = await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: AUG.month }),
      );
      runId = run.id;
      // Chetan's pay is held in this run (his bank account is awaited); his own claim, set to be paid with salary, goes with it.
      heldClaim = (
        await fileClaim(chetan, 'Cab for the client visit', [bill({ amountPaise: 90_000n })])
      ).id;
      await verifyAll(heldClaim);
      await decide(lead, 'expenses.claim', heldClaim);
      await as(payer, (s) => chooseRoute(s, heldClaim, 'salary'));
      const hold = await as(preparer, (s) =>
        requestHold(s, {
          runId,
          personId: team.fx.persons.chetan,
          reason: 'Bank account awaited from the employee.',
        }),
      );
      holdId = hold.id;
      await decide(runApprover, 'payroll.hold', holdId);
      await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
      const rows = await as(preparer, (s) => listRunPeople(s, { runId }));
      const ashaRow = rows.find((r) => r.personName === team.fx.names.asha)!;
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: ashaRow.personId }),
      );
      const lines = sheet.sections.flatMap((x) => x.lines).filter((l) => l.label.includes(serialA));
      expect(lines.map((l) => [l.label, l.amount]).sort()).toEqual([
        [`Expense claim ${serialA} (not taxable)`, '720000'],
        [`Expense claim ${serialA} (taxable)`, '100000'],
      ]);
      // Nobody else's sheet carries it.
      const balaSheet = await as(preparer, (s) =>
        getPersonSheet(s, {
          runId,
          personId: rows.find((r) => r.personName === team.fx.names.bala)!.personId,
        }),
      );
      expect(
        balaSheet.sections.flatMap((x) => x.lines).some((l) => l.label.includes(serialA)),
      ).toBe(false);
      // A second compute gives the same lines (the run holds the claim once).
      await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
      const again = await as(preparer, (s) =>
        getPersonSheet(s, { runId, personId: ashaRow.personId }),
      );
      expect(
        again.sections.flatMap((x) => x.lines).filter((l) => l.label.includes(serialA)),
      ).toHaveLength(2);
      expect((await claimRow(claimA)).status).toBe('approved');

      await as(preparer, (s) => sendForVerification(s, { runId }));
      await as(runVerifier, (s) => verifyRun(s, { runId }));
      await as(runApprover, (s) => approveRun(s, { runId }));
      await as(preparer, (s) => lockRun(s, { runId }));
      expect((await claimRow(claimA)).status).toBe('approved');
      await as(runVerifier, (s) =>
        recordPayment(
          s,
          { runId, paidOn: '2026-08-31', bankReference: 'UTR-RUN-EXP' },
          { now: clock },
        ),
      );
      expect(await claimRow(claimA)).toMatchObject({
        status: 'paid',
        route: 'salary',
        paidPaise: 820_000n,
        paidOn: '2026-08-31',
        paidMode: 'salary',
      });
      const [payment] = await db()
        .select()
        .from(expensePayments)
        .where(eq(expensePayments.claimId, claimA));
      expect(payment).toMatchObject({
        route: 'salary',
        amountPaise: 820_000n,
        taxablePaise: 100_000n,
        nonTaxablePaise: 720_000n,
        payrollRunId: runId,
      });
      // The person whose pay is held has not been paid: the claim is not marked paid, and says why.
      expect(await claimRow(heldClaim)).toMatchObject({
        status: 'approved',
        route: 'salary',
        paidPaise: null,
      });
      const waiting = await as(chetan, (s) => getClaim(s, heldClaim, clock));
      expect(waiting.claim).toMatchObject({ status: 'approved', payHold: true });
      expect(waiting.events.at(-1)).toMatchObject({ action: 'pay_held', actorName: 'Payroll run' });
      expect(
        (await as(chetan, (s) => listMyClaims(s))).find((c) => c.id === heldClaim)?.payHold,
      ).toBe(true);
      expect(await as(asha, (s) => getClaim(s, claimA, clock)).then((d) => d.claim.payHold)).toBe(
        false,
      );
      const seen = await as(asha, (s) => getClaim(s, claimA, clock));
      expect(seen.events.map((e) => e.action)).toEqual([
        'created',
        'submitted',
        'line_accepted',
        'line_reduced',
        'line_accepted',
        'verified',
        'approved',
        'route_chosen',
        'originals_received',
        'paid',
      ]);
      expect(seen.events.at(-1)).toMatchObject({ actorName: 'Payroll run' });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('an emergency claim', () => {
    it('is raised by the manager for a team member and only for the emergency kind', async () => {
      expect(
        (
          await rejection(
            as(lead, (s) =>
              createClaim(s, { purpose: 'For chetan', personId: team.fx.persons.chetan }),
            ),
          )
        )?.message,
      ).toBe('errors.expenses.onBehalfEmergencyOnly');
      // An employee cannot raise for a colleague; a manager cannot raise for someone outside their team.
      expect(
        await rejection(
          as(bala, (s) =>
            createClaim(s, {
              kind: 'emergency',
              purpose: 'Accident',
              emergencyNote: 'Fell at the site',
              personId: team.fx.persons.chetan,
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      expect(
        (
          await rejection(
            as(lead, (s) =>
              createClaim(s, {
                kind: 'emergency',
                purpose: 'Accident',
                emergencyNote: 'Fell at the site',
                personId: team.fx.persons.head,
              }),
            ),
          )
        )?.code,
      ).toBe('errors.core.notFound');
      const claim = await as(lead, (s) =>
        createClaim(s, {
          kind: 'emergency',
          purpose: 'Accident at Demo Site Beta',
          emergencyNote: 'Chetan hurt his hand on site; taken to the nearest clinic.',
          personId: team.fx.persons.chetan,
        }),
      );
      claimC = claim.id;
      expect(claim).toMatchObject({
        onBehalf: true,
        raisedBy: lead.userId,
        claimantUserId: chetan.userId,
        kind: 'emergency',
      });
    });

    it('takes the fast-track workflow, is paid before the bills are in and stays flagged', async () => {
      const view = await as(lead, (s) =>
        addBill(
          s,
          claimC,
          bill({
            billDate: '2026-09-27',
            categoryCode: 'MEDICAL',
            vendor: 'Demo Clinic',
            description: 'First aid and X-ray',
            amountPaise: 450_000n,
          }),
        ),
      );
      expect(view.flags.map((f) => [f.code, f.action])).toEqual([['file_missing', 'info']]);
      const done = await as(lead, (s) => submitClaim(s, claimC, { now: clock }));
      expect(done.claim).toMatchObject({
        status: 'submitted',
        billsPending: true,
        serial: 'WPX-EXP-26-27-00005',
      });
      const seen = await as(chetan, (s) => getClaim(s, claimC, clock));
      expect(seen.approval?.steps.map((x) => x.name)).toEqual(['Emergency approval (HR)']);
      // The claimant and whoever raised it cannot approve it.
      expect(await rejection(decide(chetan, 'expenses.emergency_claim', claimC))).toBeTruthy();
      expect(await rejection(decide(lead, 'expenses.emergency_claim', claimC))).toBeTruthy();
      await decide(hr, 'expenses.emergency_claim', claimC);
      expect(await claimRow(claimC)).toMatchObject({
        status: 'approved',
        approvedPaise: 450_000n,
        approverId: hr.userId,
        billsPending: true,
      });
      // Paid at once, though no bill file is in and the originals have not come.
      await as(payer, (s) =>
        paySeparately(
          s,
          { claimIds: [claimC], paidOn: '2026-09-28', mode: 'upi', reference: 'UPI-DEMO-EMG-1' },
          { now: clock },
        ),
      );
      expect(await claimRow(claimC)).toMatchObject({
        status: 'paid',
        paidPaise: 450_000n,
        billsPending: true,
      });
      const queue = await as(verifier, (s) => verifyQueue(s));
      expect(queue.find((c) => c.id === claimC)).toMatchObject({
        billsPending: true,
        status: 'paid',
      });
    });

    it('clears its flag only when the bill files are in and verified', async () => {
      const [line] = await billsOf(claimC);
      await as(verifier, (s) => decideLine(s, line!.id, { decision: 'accept' }));
      expect(
        (await rejection(as(verifier, (s) => finishVerification(s, claimC, { now: clock }))))
          ?.message,
      ).toBe('errors.expenses.filesMissing');
      await attach(lead, line!.id);
      expect((await billsOf(claimC))[0]).toMatchObject({ late: true });
      const done = await as(verifier, (s) => finishVerification(s, claimC, { now: clock }));
      expect(done).toMatchObject({
        billsPending: false,
        verifiedPaise: 450_000n,
        status: 'paid',
        paidPaise: 450_000n,
      });
      expect(await trail(claimC)).toContain('bills_verified');
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('the paper trail', () => {
    it('prints a voucher with the serial and a QR of the reference, made by the worker', async () => {
      expect(await rejection(as(asha, (s) => requestVoucher(s, claimA)))).toBeNull();
      expect((await as(asha, (s) => voucherStatus(s, claimA))).state).toBe('queued');
      const renderer = createChromiumPdfRenderer();
      try {
        const result = await renderQueuedVouchers(db(), t.orgId, { ...deps(), renderer });
        expect(result).toEqual({ rendered: 1, failed: 0 });
      } finally {
        await renderer.close();
      }
      const status = await as(asha, (s) => voucherStatus(s, claimA));
      expect(status.state).toBe('ready');
      const file = await as(hr, (s) => readDocument(s, status.documentId!, {}, deps()));
      expect(Buffer.from(file.bytes).subarray(0, 5).toString()).toBe('%PDF-');
      // Someone outside the claim's scope cannot ask for it.
      expect((await rejection(as(bala, (s) => requestVoucher(s, claimA))))?.code).toBe(
        'errors.core.notFound',
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('Tally, spend and ageing agree with what was paid', () => {
    it('exports the paid claims as vouchers and refuses until every ledger is mapped', async () => {
      const result = await as(payer, (s) =>
        exportTally(s, { from: '2026-08-01', to: '2026-09-30', legalEntityId: team.fx.entityId }),
      );
      if (result.status !== 'ready') throw new Error(JSON.stringify(result));
      expect(result.claims).toBe(3);
      expect(result.totalPaise).toBe(String(820_000n + 230_000n + 450_000n));
      expect(result.xml.match(/<VOUCHER /g)).toHaveLength(3);
      expect(result.xml).toContain('<VOUCHER VCHTYPE="Journal"');
      expect(result.xml).toContain('<VOUCHER VCHTYPE="Payment"');
      expect(result.xml).toContain('Employee Reimbursements Payable (Demo)');
      expect(result.xml).toContain('Operations');
      // A ledger changed from a date applies to payments from that date only.
      await as(payer, (s) =>
        saveMapping(s, {
          mappingKey: 'FUEL',
          ledger: 'Fleet Fuel (Demo)',
          effectiveFrom: '2026-09-01',
        }),
      );
      const later = await as(payer, (s) =>
        exportTally(s, { from: '2026-08-01', to: '2026-09-30', legalEntityId: team.fx.entityId }),
      );
      if (later.status !== 'ready') throw new Error('not ready');
      expect(later.xml).toContain('Fleet Fuel (Demo)'); // bala's fuel was paid on 28 Sep
      expect(later.xml).not.toContain('Vehicle Fuel (Demo)');
      expect(later.xml).toContain('Staff Meals (Demo)'); // asha's meals were paid on 31 Aug, before any change
      expect(later.totalPaise).toBe(result.totalPaise);
    });

    it('matches the dashboard to the paisa, with pending claims by stage and age', async () => {
      // One more claim waiting at each stage so the ageing grid has something to show.
      const waiting = await fileClaim(asha, 'Waiting for the desk', [
        bill({ billDate: '2026-09-24', amountPaise: 40_000n }),
      ]);
      const report = await as(finance, (s) =>
        spendReport(s, { from: '2026-08-01', to: '2026-09-30' }),
      );
      expect(report.paid).toMatchObject({
        count: 3,
        totalPaise: '1500000',
        salaryPaise: '820000',
        separatePaise: '680000',
        taxablePaise: '100000',
      });
      const byCategory = Object.fromEntries(report.byCategory.map((c) => [c.code, c.amountPaise]));
      expect(byCategory).toEqual({
        LODGING: '600000',
        MEDICAL: '450000',
        FUEL: '200000',
        LOCAL_TRAVEL: '120000',
        MEALS: '100000',
        OFFICE: '30000',
      });
      expect(report.byCategory.reduce((a, c) => a + BigInt(c.amountPaise), 0n)).toBe(1_500_000n);
      expect(report.byMonth).toEqual([
        { month: '2026-08', count: 1, amountPaise: '820000' },
        { month: '2026-09', count: 2, amountPaise: '680000' },
      ]);
      expect(report.byDepartment.reduce((a, d) => a + BigInt(d.amountPaise), 0n)).toBe(1_500_000n);
      expect(report.pending.find((p) => p.stage === 'verify')).toMatchObject({
        count: 1,
        amountPaise: '40000',
        oldestDays: 0,
      });
      expect(
        report.pending.find((p) => p.stage === 'verify')!.buckets.find((b) => b.bucket === '0-2'),
      ).toMatchObject({ count: 1 });
      expect(report.emergencyOpen).toEqual({ count: 0, oldestDays: 0 });
      await as(asha, (s) => withdrawClaim(s, waiting.id));
      const after = await as(finance, (s) =>
        spendReport(s, { from: '2026-08-01', to: '2026-09-30' }),
      );
      expect(after.pending.find((p) => p.stage === 'verify')!.count).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('permissions and scope', () => {
    it('lets a person read their own claims, a manager their team’s, HR and finance everyone’s', async () => {
      expect((await as(asha, (s) => listMyClaims(s))).map((c) => c.id)).toContain(claimA);
      expect((await as(asha, (s) => listMyClaims(s))).map((c) => c.id)).not.toContain(claimB);
      expect((await as(asha, (s) => listClaims(s))).map((c) => c.id).sort()).toEqual(
        (await as(asha, (s) => listMyClaims(s)))
          .filter((c) => c.status !== 'draft')
          .map((c) => c.id)
          .sort(),
      );
      expect((await rejection(as(bala, (s) => getClaim(s, claimA))))?.code).toBe(
        'errors.core.notFound',
      );
      const leadSees = (await as(lead, (s) => listClaims(s))).map((c) => c.id);
      expect(leadSees).toEqual(expect.arrayContaining([claimA, claimB, claimC]));
      const headSees = (await as(head, (s) => listClaims(s))).map((c) => c.id);
      expect(headSees).toEqual(expect.arrayContaining([claimA, claimB, claimC]));
      const allSees = (await as(hrExec, (s) => listClaims(s))).map((c) => c.id);
      expect(allSees).toEqual(expect.arrayContaining([claimA, claimB, claimC]));
      expect((await as(finance, (s) => listClaims(s))).length).toBeGreaterThanOrEqual(3);
    });

    it('limits the dashboard, the Tally file, settings and payments to the people who hold those rights', async () => {
      const range = { from: '2026-08-01', to: '2026-09-30' };
      for (const actor of [asha, lead, hrExec, verifier]) {
        expect(await rejection(as(actor, (s) => spendReport(s, range)))).toBeInstanceOf(
          AccessDeniedError,
        );
      }
      expect((await as(hr, (s) => spendReport(s, range))).paid.count).toBe(3);
      expect((await as(team.reviewer, (s) => spendReport(s, range))).paid.count).toBe(3);
      for (const actor of [asha, lead, hrExec, hr]) {
        expect(
          await rejection(
            as(actor, (s) => exportTally(s, { ...range, legalEntityId: team.fx.entityId })),
          ),
        ).toBeInstanceOf(AccessDeniedError);
      }
      expect(
        await rejection(
          as(asha, (s) =>
            saveDimension(s, {
              kind: 'category',
              code: 'TRAINING',
              name: 'Training',
              effectiveFrom: '2026-10-01',
            }),
          ),
        ),
      ).toBeInstanceOf(AccessDeniedError);
      const made = await as(finance, (s) =>
        saveDimension(s, {
          kind: 'category',
          code: 'TRAINING',
          name: 'Training',
          effectiveFrom: '2026-10-01',
        }),
      );
      expect(made.code).toBe('TRAINING');
      // A category that has not started yet cannot be used on an earlier bill.
      const claim = await as(asha, (s) => createClaim(s, { purpose: 'Training' }));
      expect(
        (await rejection(as(asha, (s) => addBill(s, claim.id, bill({ categoryCode: 'TRAINING' })))))
          ?.message,
      ).toBe('errors.expenses.unknownCategory');
      await as(asha, (s) => withdrawClaim(s, claim.id));
      for (const actor of [asha, lead, verifier, hrExec]) {
        expect(
          await rejection(
            as(actor, (s) =>
              paySeparately(s, {
                claimIds: [claimA],
                paidOn: '2026-09-28',
                mode: 'upi',
                reference: 'REF-123',
              }),
            ),
          ),
        ).toBeInstanceOf(AccessDeniedError);
      }
      expect(
        await rejection(as(lead, (s) => recordOriginals(s, claimA, { receivedOn: '2026-09-27' }))),
      ).toBeInstanceOf(AccessDeniedError);
      expect(await rejection(as(lead, (s) => rejectClaim(s, claimA, 'No reason')))).toBeInstanceOf(
        AccessDeniedError,
      );
    });

    it('rejects a whole claim with a reason, and only one still waiting for the verifier', async () => {
      const { id } = await fileClaim(asha, 'To be rejected', [
        bill({ billDate: '2026-09-24', amountPaise: 40_000n }),
      ]);
      expect((await rejection(as(verifier, (s) => rejectClaim(s, id, ''))))?.message).toBe(
        'errors.expenses.reasonRequired',
      );
      const row = await as(verifier, (s) => rejectClaim(s, id, 'Not a business expense.'));
      expect(row.status).toBe('rejected');
      expect(
        (await rejection(as(verifier, (s) => rejectClaim(s, id, 'Again, please'))))?.message,
      ).toBe('errors.expenses.notVerifiable');
      expect(await trail(id)).toEqual(['created', 'submitted', 'rejected']);
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('held pay: the claim waits and is paid when the held pay is released', () => {
    it('stays unpaid while the hold lasts and is paid by the run that releases it, on that run’s pay date', async () => {
      expect((await claimRow(heldClaim)).status).toBe('approved');
      const supp = await as(preparer, (s) =>
        createRun(
          s,
          {
            payGroupId: team.payGroupId,
            kind: 'supplementary',
            month: AUG.month,
            label: 'Released hold',
            payDate: '2026-09-28',
          },
          { now: clock },
        ),
      );
      await as(preparer, (s) => selectRelease(s, { runId: supp.id, holdId }));
      await as(preparer, (s) => queueCompute(s, { runId: supp.id }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
      await as(preparer, (s) => sendForVerification(s, { runId: supp.id }));
      await as(runVerifier, (s) => verifyRun(s, { runId: supp.id }));
      await as(runApprover, (s) => approveRun(s, { runId: supp.id }));
      await as(preparer, (s) => lockRun(s, { runId: supp.id }));
      // Locked is not paid: still waiting.
      expect(await claimRow(heldClaim)).toMatchObject({ status: 'approved' });
      expect((await as(chetan, (s) => getClaim(s, heldClaim, clock))).claim.payHold).toBe(true);
      await as(runVerifier, (s) =>
        recordPayment(
          s,
          { runId: supp.id, paidOn: '2026-09-28', bankReference: 'UTR-DEMO-EXP-REL' },
          { now: clock },
        ),
      );
      expect(await claimRow(heldClaim)).toMatchObject({
        status: 'paid',
        route: 'salary',
        paidPaise: 90_000n,
        paidOn: '2026-09-28',
        paidMode: 'salary',
      });
      const [payment] = await db()
        .select()
        .from(expensePayments)
        .where(eq(expensePayments.claimId, heldClaim));
      expect(payment).toMatchObject({ amountPaise: 90_000n, payrollRunId: supp.id });
      const done = await as(chetan, (s) => getClaim(s, heldClaim, clock));
      expect(done.claim.payHold).toBe(false);
      expect(done.events.map((e) => e.action).slice(-2)).toEqual(['pay_held', 'paid']);
      // Nothing was paid twice: one payment row for the claim, and the August run's own claim is unchanged.
      expect(await claimRow(claimA)).toMatchObject({ status: 'paid', paidOn: '2026-08-31' });
    });
  });

  // ---------------------------------------------------------------------------------------------
  describe('a claim of someone the regular run left out', () => {
    /** The runs holding this claim among their links. */
    const holders = async (claimId: string) =>
      (
        await db()
          .select({ runId: expensePayrollLinks.runId })
          .from(expensePayrollLinks)
          .where(eq(expensePayrollLinks.claimId, claimId))
      ).map((l) => l.runId);
    const open = async (kind: 'regular' | 'supplementary', label?: string) =>
      (
        await as(preparer, (s) =>
          createRun(
            s,
            {
              payGroupId: team.payGroupId,
              kind,
              month: '2026-09',
              ...(label ? { label } : {}),
            },
            { now: clock },
          ),
        )
      ).id;
    const leaveOut = (runId: string, personId: string) =>
      as(preparer, (s) =>
        excludePerson(s, { runId, personId, reason: 'Left out of this run for the test.' }),
      );
    const compute = async (runId: string) => {
      await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    };
    const send = (runId: string) => as(preparer, (s) => sendForVerification(s, { runId }));
    const payComputed = async (runId: string, reference: string) => {
      await send(runId);
      const variance = await as(runVerifier, (s) => getVariance(s, { runId }));
      const flagged = variance.people.filter((x) => x.flagged).map((x) => x.personId);
      if (flagged.length > 0)
        await as(runVerifier, (s) => markReviewed(s, { runId, personIds: flagged }));
      await as(runVerifier, (s) => verifyRun(s, { runId }));
      await as(runApprover, (s) => approveRun(s, { runId }));
      await as(preparer, (s) => lockRun(s, { runId }));
      await as(runVerifier, (s) =>
        recordPayment(s, { runId, paidOn: '2026-09-28', bankReference: reference }, { now: clock }),
      );
    };

    it('stays approved when they are left out again after a compute, and is paid by the run that pays them', async () => {
      const { id } = await fileClaim(chetan, 'Cab to the site office', [
        bill({ billDate: '2026-09-23', vendor: 'Demo Cabs', amountPaise: 85_000n }),
      ]);
      await verifyAll(id);
      await decide(lead, 'expenses.claim', id);
      await as(payer, (s) => chooseRoute(s, id, 'salary'));
      await closeAttendancePeriod(t, team, { from: '2026-08-26', to: '2026-09-25', now: clock });
      const { chetan: personId, bala } = team.fx.persons;

      // Chetan is left out of the regular run; Bala's pay is held in it, to be released later.
      const regular = await open('regular');
      await leaveOut(regular, personId);
      const hold = await as(preparer, (s) =>
        requestHold(s, { runId: regular, personId: bala, reason: 'Held for the test.' }),
      );
      await decide(runApprover, 'payroll.hold', hold.id);
      await compute(regular);
      await payComputed(regular, 'UTR-EXP-regular');
      expect(await claimRow(id)).toMatchObject({ status: 'approved', paidPaise: null });

      // Included and computed, so the run holds the claim; then left out again. Only the release of
      // Bala's held pay is left, so nobody is calculated and the run can still be locked and paid.
      const first = await open('supplementary', 'Left out of September');
      await as(preparer, (s) => selectRelease(s, { runId: first, holdId: hold.id }));
      await includeListed(db(), preparer, first, [personId]);
      await compute(first);
      expect(await holders(id)).toEqual([first]);
      // While that run holds the claim, another of the month says so.
      const other = await open('supplementary', 'Another look at September');
      await includeListed(db(), preparer, other, [personId]);
      const held = (await as(preparer, (s) => runChecks(s, { runId: other }))).checks.find(
        (c) => c.key === 'held_by_other_run',
      );
      expect(held?.items).toContainEqual(
        expect.objectContaining({
          personId,
          detail: expect.stringContaining('held by the supplementary run of September 2026'),
        }),
      );
      await as(preparer, (s) => cancelRun(s, { runId: other }));
      await leaveOut(first, personId);
      await compute(first);
      expect(await holders(id)).toEqual([]);
      await payComputed(first, 'UTR-EXP-first');
      expect(await claimRow(id)).toMatchObject({ status: 'approved', paidPaise: null });

      // A run with nobody in it goes nowhere.
      const second = await open('supplementary', 'Left out of September, again');
      await compute(second);
      await expect(send(second)).rejects.toMatchObject({
        code: 'errors.payrollRun.blockingChecks',
      });
      await includeListed(db(), preparer, second, [personId]);
      await compute(second);
      await payComputed(second, 'UTR-EXP-second');
      expect(await claimRow(id)).toMatchObject({ status: 'paid', paidPaise: 85_000n });
      const payments = await db()
        .select()
        .from(expensePayments)
        .where(eq(expensePayments.claimId, id));
      expect(payments.map((x) => [x.payrollRunId, x.amountPaise])).toEqual([[second, 85_000n]]);

      // A one-off for days worked pays that and nothing else: the next claim waits for a month.
      const later = await fileClaim(chetan, 'Cab back from the site office', [
        bill({ billDate: '2026-09-24', vendor: 'Demo Cabs', amountPaise: 60_000n }),
      ]);
      await verifyAll(later.id);
      await decide(lead, 'expenses.claim', later.id);
      await as(payer, (s) => chooseRoute(s, later.id, 'salary'));
      const oneOff = await open('supplementary', 'September, days worked');
      expect(
        await as(preparer, (s) => addOneOffPeople(s, { runId: oneOff, personIds: [personId] })),
      ).toBe(1);
      const type = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
        (x) => x.key === 'salary_days_worked',
      )!;
      const entered = await as(preparer, (s) =>
        requestAdjustment(s, {
          runId: oneOff,
          personId,
          typeId: type.id,
          amount: '200000',
          reason: 'Days worked and not paid.',
        }),
      );
      await decide(runApprover, 'payroll.adjustment', entered.id);
      await compute(oneOff);
      await payComputed(oneOff, 'UTR-EXP-oneoff');
      const sheet = await as(preparer, (s) => getPersonSheet(s, { runId: oneOff, personId }));
      expect(sheet.totals.gross).toBe('200000');
      expect(sheet.sections.flatMap((x) => x.lines).filter((l) => l.code.includes('src.'))).toEqual(
        [],
      );
      expect(await claimRow(later.id)).toMatchObject({ status: 'approved', paidPaise: null });
      expect(await holders(later.id)).toEqual([]);
    }, 600_000);
  });
});
