import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, desc, eq, sql } from '@solarhr/db/orm';
import {
  billReads,
  billCaptures,
  approvalRequests,
  documentUploadIntents,
  locations,
  pettyCashChanges,
  pettyCashDayCloses,
  pettyCashDrafts,
  pettyCashFloats,
  pettyCashReplenishments,
  pettyCashSettings,
  pettyCashVouchers,
  users,
} from '@solarhr/db';
import {
  approveRequest,
  sendBackRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { completeUpload } from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  addBill,
  storedUpload,
  completeBillUpload as completeClaimBill,
  getClaim,
  createClaim,
  requestBillUpload as requestClaimBill,
  submitClaim,
} from '@solarhr/module-expenses';
import { grantRole } from '@solarhr/module-attendance/testing';
import {
  CANCEL_ENTITY,
  FLOAT_CHANGE_ENTITY,
  REPLENISHMENT_ENTITY,
  SETTINGS_ENTITY,
  VARIANCE_ENTITY,
  VOUCHER_ENTITY,
  closeDay,
  completeBillUpload,
  dayToClose,
  getSettings,
  postDraft,
  proposeFloat,
  proposeLimit,
  proposeSettings,
  proposeTopUp,
  receiveCash,
  receiveReplenishment,
  requestBillUpload,
  requestCancel,
  requestReplenishment,
  saveDraft,
  setPettyCashClockOverride,
  signHandover,
  startHandover,
  type DraftInput,
} from './index';
import { vouchersForClaim } from './duplicate';
import { overlap, personOf, seedPettyCashForTest, someCategory } from './testing';

/*
 * The ledger of a site office's cash, told once with invented people: accounts (Vikram) opens a
 * float for Sameer, the director approves, vouchers are numbered as they are posted, days are
 * closed against a count, a voucher is cancelled, the spend is replenished and the float is handed
 * to Farhan. Along the way, every door that would edit a posted voucher, post into a closed day,
 * let a custodian approve their own money or take the balance below zero is tried and refused.
 */

const gate = await databaseTestGate();

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpXWgAAAABJRU5ErkJggg==',
  'base64',
);

const D1 = '2026-06-01';
const D2 = '2026-06-02';
const D3 = '2026-06-03';
const D4 = '2026-06-04';

const pin = (day: string) => setPettyCashClockOverride(() => new Date(`${day}T10:00:00+05:30`));

describe.skipIf(!gate.available)('petty cash ledger', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let accounts: Actor;
  let director: Actor;
  let custodian: Actor;
  let farhan: Actor;
  let outsider: Actor;
  let hr: Actor;
  let admin: Actor;
  let sameerId: string;
  let farhanId: string;
  let category: string;
  let floatId: string;
  let secondFloatId: string;

  const db = () => t.client.db;
  const deps = () => ({ store: storage.store });
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>): Promise<R> =>
    withScope(db(), actor, work);

  /** The words of a refusal, the database's own included. */
  const refusal = async (work: () => Promise<unknown>): Promise<string> => {
    try {
      await work();
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; code?: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };

  const requestOf = async (entityType: string, entityId: string) =>
    (
      await db()
        .select()
        .from(approvalRequests)
        .where(
          and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
        )
        .orderBy(desc(approvalRequests.createdAt))
    )[0]!;
  const approve = async (actor: Actor, entityType: string, entityId: string) => {
    const request = await requestOf(entityType, entityId);
    return as(actor, (s) => approveRequest(s, request.id, { comment: null }));
  };

  const float = async (id = floatId) =>
    (await db().select().from(pettyCashFloats).where(eq(pettyCashFloats.id, id)))[0]!;
  const book = (id = floatId) =>
    db()
      .select()
      .from(pettyCashVouchers)
      .where(eq(pettyCashVouchers.floatId, id))
      .orderBy(asc(pettyCashVouchers.seq));

  /** Every number in turn and every balance following from the last. */
  const expectSoundBook = async (id = floatId) => {
    const rows = await book(id);
    let balance = 0n;
    rows.forEach((row, index) => {
      expect(row.number).toBe(index + 1);
      balance += row.type === 'receipt' ? row.amountPaise : -row.amountPaise;
      expect(row.balanceAfterPaise).toBe(balance);
      expect(row.balanceAfterPaise >= 0n).toBe(true);
    });
    expect((await float(id)).balancePaise).toBe(balance);
  };

  const payment = (over: Partial<DraftInput> = {}): DraftInput => ({
    floatId,
    type: 'payment',
    txnDate: D1,
    party: 'Demo Hardware Stores',
    purpose: 'Cable ties and tape',
    categoryCode: category,
    amountPaise: 120_000n,
    ...over,
  });
  const draft = (over: Partial<DraftInput> = {}, actor = custodian) =>
    as(actor, (s) => saveDraft(s, payment(over)));
  const post = (draftId: string, actor = custodian, duplicateReason?: string) =>
    as(actor, (s) => postDraft(s, draftId, { duplicateReason }));
  const pay = async (over: Partial<DraftInput> = {}, actor = custodian) => {
    const made = await draft(over, actor);
    const result = await post(made.id, actor);
    if (result.status !== 'posted') throw new Error(`not posted: ${result.reasons.join()}`);
    return result;
  };
  /** Rupees as a count of notes and loose paise. */
  const count = (paise: bigint) => ({ '1': Number(paise % 100n), '100': Number(paise / 100n) });

  const openFloat = async (code: string, person: string, limit: bigint, opening: bigint) => {
    // A location of the Pune entity.
    const [location] = await db()
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, t.orgId), eq(locations.legalEntityId, t.id('entity:DHE'))))
      .limit(1);
    return as(accounts, (s) =>
      proposeFloat(s, {
        code,
        name: `${code} site office`,
        legalEntityId: t.id('entity:DHE'),
        locationId: location!.id,
        custodianPersonId: person,
        limitPaise: limit,
        openingPaise: opening,
      }),
    );
  };

  beforeAll(async () => {
    storage = await createTestObjectStore();
    t = await createSeededTestDatabase();
    await seedPettyCashForTest(t);
    accounts = await t.actor('payroll');
    director = await t.actor('director');
    custodian = await t.actor('employee');
    farhan = await t.actor('manager');
    outsider = await t.actor('interviewer');
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    sameerId = await personOf(t, 'employee');
    farhanId = await personOf(t, 'manager');
    category = await someCategory(t);
    pin(D1);
  }, 600_000);

  afterAll(async () => {
    setPettyCashClockOverride(null);
    await storage?.cleanup();
    await t?.drop();
  });

  it('opens a float only when a second person approves, never the custodian or the maker', async () => {
    const made = await openFloat('PUN1', sameerId, 2_000_000n, 1_000_000n);
    floatId = made.floatId;
    expect((await float()).status).toBe('proposed');
    expect(await refusal(() => approve(custodian, FLOAT_CHANGE_ENTITY, made.changeId))).not.toBe(
      'NOT REFUSED',
    );
    expect(await refusal(() => approve(accounts, FLOAT_CHANGE_ENTITY, made.changeId))).not.toBe(
      'NOT REFUSED',
    );
    // No cash and no voucher before approval.
    expect(await refusal(() => as(custodian, (s) => receiveCash(s, made.changeId)))).toMatch(
      /floatNotOpen/,
    );
    await approve(director, FLOAT_CHANGE_ENTITY, made.changeId);
    expect(await float()).toMatchObject({ status: 'active', balancePaise: 0n });

    expect(await refusal(() => as(farhan, (s) => receiveCash(s, made.changeId)))).not.toBe(
      'NOT REFUSED',
    );
    const receipt = await as(custodian, (s) => receiveCash(s, made.changeId));
    expect(receipt.label).toBe('PUN1/26-27/0001');
    expect((await float()).balancePaise).toBe(1_000_000n);
    expect(await refusal(() => as(custodian, (s) => receiveCash(s, made.changeId)))).toMatch(
      /notApproved/,
    );
  });

  it('gives a draft no number, and a posted voucher the next one', async () => {
    const made = await draft();
    expect(await book()).toHaveLength(1);
    const result = await post(made.id);
    expect(result).toMatchObject({ status: 'posted', label: 'PUN1/26-27/0002' });
    expect((await float()).balancePaise).toBe(880_000n);
    expect(await refusal(() => post(made.id))).toMatch(/notEditable/);
    await expectSoundBook();
  });

  it('sends a payment above the voucher limit to accounts before it is posted', async () => {
    const made = await draft({ amountPaise: 600_000n, party: 'Demo Crane Hire' });
    expect(await post(made.id)).toMatchObject({
      status: 'sent_for_approval',
      reasons: ['over_limit'],
    });
    expect(await book()).toHaveLength(2);
    expect(await refusal(() => post(made.id))).toMatch(/awaitingApproval/);
    expect(await refusal(() => approve(custodian, VOUCHER_ENTITY, made.id))).not.toBe(
      'NOT REFUSED',
    );
    // A sent draft is not edited.
    expect(await refusal(() => draft({ draftId: made.id, amountPaise: 100n }))).toMatch(
      /notEditable/,
    );
    // Never sent back: the request would stay open and the payment could not be asked again.
    const sent = await requestOf(VOUCHER_ENTITY, made.id);
    expect(
      await refusal(() =>
        as(accounts, (s) => sendBackRequest(s, sent.id, { comment: 'Check the amount' })),
      ),
    ).toMatch(/noSendBack/);
    await approve(accounts, VOUCHER_ENTITY, made.id);
    expect(await post(made.id)).toMatchObject({ status: 'posted', label: 'PUN1/26-27/0003' });
    const rows = await book();
    expect(rows[2]!.approvedBy).toBe(accounts.userId);
    expect(rows[2]!.balanceAfterPaise).toBe(280_000n);
  });

  it('never takes the balance below zero', async () => {
    const made = await draft({ amountPaise: 300_000n });
    expect(await refusal(() => post(made.id))).toMatch(/notEnoughCash/);
    // The database refuses it too, whatever code inserts the row.
    expect(
      await refusal(() =>
        as(custodian, (s) =>
          s.tx.insert(pettyCashVouchers).values({
            orgId: t.orgId,
            floatId,
            legalEntityId: t.id('entity:DHE'),
            custodianPersonId: sameerId,
            type: 'payment',
            source: 'manual',
            draftId: made.id,
            postingDate: D1,
            txnDate: D1,
            party: made.party,
            purpose: made.purpose,
            categoryCode: made.categoryCode,
            amountPaise: made.amountPaise,
            postedBy: custodian.userId!,
          }),
        ),
      ),
    ).toMatch(/below zero/);
    await expectSoundBook();
  });

  it('never edits or deletes a posted voucher, on any connection', async () => {
    const [first] = await book();
    const change = (s: ScopedSession) =>
      s.tx
        .update(pettyCashVouchers)
        .set({ amountPaise: 1n })
        .where(eq(pettyCashVouchers.id, first!.id));
    const remove = (s: ScopedSession) =>
      s.tx.delete(pettyCashVouchers).where(eq(pettyCashVouchers.id, first!.id));
    for (const actor of [custodian, accounts, admin]) {
      expect(await refusal(() => as(actor, change))).toMatch(/permission denied/);
      expect(await refusal(() => as(actor, remove))).toMatch(/permission denied/);
    }
    // The owner connection (migrations, seeds, support) is refused by the trigger.
    expect(
      await refusal(() =>
        db()
          .update(pettyCashVouchers)
          .set({ number: 99 })
          .where(eq(pettyCashVouchers.id, first!.id)),
      ),
    ).toMatch(/never edited or deleted/);
    expect(
      await refusal(() =>
        db().delete(pettyCashVouchers).where(eq(pettyCashVouchers.id, first!.id)),
      ),
    ).toMatch(/never edited or deleted/);
    expect(await refusal(() => db().execute(sql`truncate petty_cash_vouchers cascade`))).toMatch(
      /never edited or deleted/,
    );
    // Nor is a float's balance, custodian or limit written around the ledger: the guard's own
    // error, whoever writes (the failed statement's text names the table and proves nothing).
    const guardError = async (work: () => Promise<unknown>) => {
      try {
        await work();
        return 'NOT REFUSED';
      } catch (error) {
        return (error as { cause?: { message?: string } }).cause?.message ?? 'no database error';
      }
    };
    const patches: [Partial<typeof pettyCashFloats.$inferInsert>, string][] = [
      [{ balancePaise: 5_000_000n }, "petty_cash: the balance is the last voucher's balance"],
      [
        { custodianPersonId: farhanId },
        'petty_cash: custodian, limit and status change only under an approved change',
      ],
      [
        { limitPaise: 9_000_000n },
        'petty_cash: custodian, limit and status change only under an approved change',
      ],
      [{ yearStartMonth: 7 }, 'petty_cash: a float keeps its code, entity and location'],
    ];
    for (const actor of [custodian, accounts, director, admin, farhan]) {
      for (const [patch, words] of patches) {
        expect(
          await guardError(() =>
            as(actor, (s) =>
              s.tx.update(pettyCashFloats).set(patch).where(eq(pettyCashFloats.id, floatId)),
            ),
          ),
        ).toBe(words);
      }
    }
    expect((await float()).balancePaise).toBe(880_000n - 600_000n);
  });

  it('numbers two postings at once one after the other: the second waits for the first', async () => {
    const [one, two] = [await draft({ amountPaise: 1_000n }), await draft({ amountPaise: 2_000n })];
    // The second must wait for the first one's lock on this float: not fail, and not be numbered.
    const [slow, fast] = await overlap(
      t,
      { actor: custodian, work: (s) => postDraft(s, one.id) },
      () => post(two.id),
    );
    const labels = [slow, fast].map((r) =>
      r.status === 'fulfilled' && r.value.status === 'posted' ? r.value.label : 'not posted',
    );
    expect(labels).toEqual(['PUN1/26-27/0004', 'PUN1/26-27/0005']);
    await expectSoundBook();
  });

  it('keeps numbers gap-free through a burst and a rolled-back posting', async () => {
    const drafts = [];
    for (let i = 0; i < 8; i += 1) drafts.push(await draft({ amountPaise: 500n }));
    const results = await Promise.all(drafts.map((d) => post(d.id)));
    expect(results.every((r) => r.status === 'posted')).toBe(true);
    expect((await book()).map((r) => r.number)).toEqual(
      Array.from({ length: 13 }, (_, i) => i + 1),
    );

    const lost = await draft({ amountPaise: 500n });
    expect(
      await refusal(() =>
        as(custodian, async (s) => {
          await postDraft(s, lost.id);
          throw new Error('the request failed after posting');
        }),
      ),
    ).toMatch(/failed after posting/);
    expect(await book()).toHaveLength(13);
    expect((await pay({ amountPaise: 500n })).label).toBe('PUN1/26-27/0014');
    await expectSoundBook();
  });

  it('closes a day against the count, and then takes no voucher on it', async () => {
    const totals = await as(custodian, (s) => dayToClose(s, floatId));
    const balance = (await float()).balancePaise;
    expect(totals).toMatchObject({ day: D1, openingPaise: 0n, closingPaise: balance });
    // Only the custodian counts.
    expect(
      await refusal(() =>
        as(accounts, (s) => closeDay(s, { floatId, day: D1, denominations: count(balance) })),
      ),
    ).toMatch(/notCustodian|denied/i);
    const closed = await as(custodian, (s) =>
      closeDay(s, { floatId, day: D1, denominations: count(balance) }),
    );
    expect(closed).toMatchObject({ variancePaise: 0n, reviewStatus: 'none' });

    const late = await draft({ amountPaise: 100n });
    expect(await refusal(() => post(late.id))).toMatch(/dayClosed/);
    expect(
      await refusal(() =>
        as(custodian, (s) =>
          s.tx.insert(pettyCashVouchers).values({
            orgId: t.orgId,
            floatId,
            legalEntityId: t.id('entity:DHE'),
            custodianPersonId: sameerId,
            type: 'payment',
            source: 'manual',
            draftId: late.id,
            postingDate: D1,
            txnDate: D1,
            party: late.party,
            purpose: late.purpose,
            categoryCode: late.categoryCode,
            amountPaise: late.amountPaise,
            postedBy: custodian.userId!,
          }),
        ),
      ),
    ).toMatch(/closed day takes no voucher/);
    // And a closed day is not rewritten or removed.
    expect(
      await refusal(() =>
        db()
          .update(pettyCashDayCloses)
          .set({ countedPaise: 0n })
          .where(eq(pettyCashDayCloses.id, closed.id)),
      ),
    ).toMatch(/a closed day is not changed/);
    expect(
      await refusal(() =>
        db().delete(pettyCashDayCloses).where(eq(pettyCashDayCloses.id, closed.id)),
      ),
    ).toMatch(/never reopened/);
  });

  it('keeps the difference between book and count, and asks why', async () => {
    pin(D2);
    await pay({ txnDate: D2, amountPaise: 50_000n });
    pin(D3);
    const blocked = await draft({ txnDate: D3, amountPaise: 100n });
    expect(await refusal(() => post(blocked.id))).toMatch(/earlierDayOpen/);
    const balance = (await float()).balancePaise;
    const short = balance - 5_000n;
    expect(
      await refusal(() =>
        as(custodian, (s) => closeDay(s, { floatId, day: D3, denominations: count(short) })),
      ),
    ).toMatch(/earlierDayOpen/);
    expect(
      await refusal(() =>
        as(custodian, (s) => closeDay(s, { floatId, day: D1, denominations: count(short) })),
      ),
    ).toMatch(/dayClosed/);
    expect(
      await refusal(() =>
        as(custodian, (s) => closeDay(s, { floatId, day: D2, denominations: count(short) })),
      ),
    ).toMatch(/reasonNeeded/);
    const closed = await as(custodian, (s) =>
      closeDay(s, {
        floatId,
        day: D2,
        denominations: count(short),
        reason: 'A fifty rupee note is missing',
      }),
    );
    expect(closed).toMatchObject({
      variancePaise: -5_000n,
      countedPaise: short,
      closingPaise: balance,
      reviewStatus: 'none',
    });
    // The book is not moved to the count.
    expect((await float()).balancePaise).toBe(balance);
  });

  it('has a large difference reviewed by a second person, never the custodian', async () => {
    expect((await post((await draft({ txnDate: D3, amountPaise: 100n })).id)).status).toBe(
      'posted',
    );
    const balance = (await float()).balancePaise;
    const closed = await as(custodian, (s) =>
      closeDay(s, {
        floatId,
        day: D3,
        denominations: count(balance - 20_000n),
        reason: 'Count is short by two hundred rupees',
      }),
    );
    expect(closed.reviewStatus).toBe('pending');
    expect(await refusal(() => approve(custodian, VARIANCE_ENTITY, closed.id))).not.toBe(
      'NOT REFUSED',
    );
    await approve(accounts, VARIANCE_ENTITY, closed.id);
    const [row] = await db()
      .select()
      .from(pettyCashDayCloses)
      .where(eq(pettyCashDayCloses.id, closed.id));
    expect(row).toMatchObject({
      reviewStatus: 'accepted',
      reviewedBy: accounts.userId,
      variancePaise: -20_000n,
    });
  });

  it('posts a missed entry today with its own date noted', async () => {
    pin(D4);
    const result = await pay({ txnDate: D2, amountPaise: 700n, purpose: 'Tea for the site crew' });
    const row = (await book()).find((r) => r.id === result.voucherId)!;
    expect(row).toMatchObject({ postingDate: D4, txnDate: D2 });
    expect(await refusal(() => draft({ txnDate: '2026-06-09' }))).toMatch(/badDate/);
  });

  it('cancels a voucher by a reversing one, after a second person agrees', async () => {
    const target = (await book())[1]!;
    const before = (await float()).balancePaise;
    expect(await refusal(() => as(custodian, (s) => requestCancel(s, target.id, 'no')))).toMatch(
      /reasonLength/,
    );
    const [opening] = await book();
    expect(
      await refusal(() =>
        as(custodian, (s) => requestCancel(s, opening!.id, 'The opening cash was wrong')),
      ),
    ).toMatch(/notCancellable/);
    const { changeId } = await as(custodian, (s) =>
      requestCancel(s, target.id, 'The goods were returned'),
    );
    expect(
      await refusal(() => as(custodian, (s) => requestCancel(s, target.id, 'Asked twice over'))),
    ).toMatch(/alreadyRequested/);
    expect(await refusal(() => approve(custodian, CANCEL_ENTITY, changeId))).not.toBe(
      'NOT REFUSED',
    );
    expect((await float()).balancePaise).toBe(before);
    await approve(accounts, CANCEL_ENTITY, changeId);

    const rows = await book();
    const reversal = rows.at(-1)!;
    expect(reversal).toMatchObject({
      type: 'receipt',
      source: 'reversal',
      reversesVoucherId: target.id,
      amountPaise: target.amountPaise,
      reason: 'The goods were returned',
    });
    // The cancelled voucher is exactly as it was.
    expect(rows.find((r) => r.id === target.id)).toEqual(target);
    expect((await float()).balancePaise).toBe(before + target.amountPaise);
    expect(
      await refusal(() => as(custodian, (s) => requestCancel(s, target.id, 'Cancel it again'))),
    ).toMatch(/alreadyCancelled/);
    await expectSoundBook();
  });

  it('replenishes what was spent, approved by another and received as a receipt', async () => {
    await pay({ type: 'receipt', txnDate: D4, amountPaise: 300n, purpose: 'Change returned' });
    const rows = await book();
    const reversed = new Set(rows.map((r) => r.reversesVoucherId));
    const spent = rows
      .filter((r) => r.source === 'manual' && !reversed.has(r.id))
      .reduce((sum, r) => sum + (r.type === 'payment' ? r.amountPaise : -r.amountPaise), 0n);
    // What is spent comes back by replenishment: a top-up cannot bring the same money first.
    const held = await float();
    expect(
      await refusal(() =>
        as(accounts, (s) =>
          proposeTopUp(s, {
            floatId,
            amountPaise: held.limitPaise - held.balancePaise,
            reason: 'Fill the box again',
          }),
        ),
      ),
    ).toMatch(/overFloatLimit/);
    const request = await as(custodian, (s) => requestReplenishment(s, floatId));
    expect(request.amountPaise).toBe(spent);
    expect(await refusal(() => as(custodian, (s) => requestReplenishment(s, floatId)))).toMatch(
      /replenishmentOpen/,
    );
    expect(await refusal(() => approve(custodian, REPLENISHMENT_ENTITY, request.id))).not.toBe(
      'NOT REFUSED',
    );
    expect(await refusal(() => as(custodian, (s) => receiveReplenishment(s, request.id)))).toMatch(
      /notApproved/,
    );
    await approve(accounts, REPLENISHMENT_ENTITY, request.id);
    const before = (await float()).balancePaise;
    const receipt = await as(custodian, (s) => receiveReplenishment(s, request.id));
    expect(receipt).toMatchObject({ type: 'receipt', source: 'replenishment' });
    expect((await float()).balancePaise).toBe(before + spent);
    const [done] = await db()
      .select()
      .from(pettyCashReplenishments)
      .where(eq(pettyCashReplenishments.id, request.id));
    expect(done).toMatchObject({ status: 'received', receiptVoucherId: receipt.id });
    expect(await refusal(() => as(custodian, (s) => requestReplenishment(s, floatId)))).toMatch(
      /nothingSpent/,
    );
    await expectSoundBook();
  });

  it('changes the limits only with a second person', async () => {
    const wanted = {
      voucherLimitPaise: 2_000_000n,
      varianceReviewPaise: 10_000n,
      duplicateNeedsApproval: true,
      backdateLimitDays: 30,
      reason: 'Site purchases are larger now',
    };
    expect(await refusal(() => as(custodian, (s) => proposeSettings(s, wanted)))).toMatch(
      /accessDenied/,
    );
    // Nor may a custodian top up, or raise the limit of, their own float.
    expect(
      await refusal(() =>
        as(custodian, (s) =>
          proposeTopUp(s, { floatId, amountPaise: 100n, reason: 'My own cash' }),
        ),
      ),
    ).toMatch(/accessDenied/);
    const { changeId } = await as(accounts, (s) => proposeSettings(s, wanted));
    expect((await as(custodian, (s) => getSettings(s))).voucherLimitPaise).toBe(500_000n);
    expect(await refusal(() => approve(accounts, SETTINGS_ENTITY, changeId))).not.toBe(
      'NOT REFUSED',
    );
    expect(
      await refusal(() =>
        as(admin, (s) => s.tx.update(pettyCashSettings).set({ voucherLimitPaise: 9n })),
      ),
    ).toMatch(/approved change/);
    await approve(director, SETTINGS_ENTITY, changeId);
    expect((await as(custodian, (s) => getSettings(s))).voucherLimitPaise).toBe(2_000_000n);
  });

  it('warns when a day’s cash to one payee passes the income-tax limit, and never blocks', async () => {
    const made = await openFloat('PUN2', farhanId, 10_000_000n, 5_000_000n);
    secondFloatId = made.floatId;
    await approve(director, FLOAT_CHANGE_ENTITY, made.changeId);
    await as(farhan, (s) => receiveCash(s, made.changeId));
    const to = { floatId: secondFloatId, txnDate: D4, party: 'Demo Transport Co' };
    expect((await pay({ ...to, amountPaise: 700_000n }, farhan)).cashLimit).toBeNull();
    const second = await pay({ ...to, party: 'demo transport co.', amountPaise: 400_000n }, farhan);
    expect(second.cashLimit).toEqual({ limitPaise: 1_000_000n, verified: false });
  });

  it('flags a bill already on an expense claim or another voucher, and asks for approval', async () => {
    const upload = async (ticket: { intentId: string }) => {
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, PNG, { contentType: 'image/png' });
    };
    const file = { fileName: 'bill.png', mediaType: 'image/png', sizeBytes: PNG.length };

    const claim = await as(custodian, (s) => createClaim(s, { purpose: 'Demo site supplies' }));
    const bill = await as(custodian, (s) =>
      addBill(s, claim.id, {
        billDate: new Date().toISOString().slice(0, 10),
        categoryCode: category,
        vendor: 'Demo Fasteners',
        billNumber: 'DF/77',
        description: 'Bolts',
        amountPaise: 15_000n,
      }),
    );
    const ticket = await as(custodian, (s) => requestClaimBill(s, bill.id, file, deps()));
    await upload(ticket);
    storedUpload(
      await as(custodian, (s) => completeClaimBill(s, bill.id, ticket.intentId, deps())),
    );
    const submitted = await as(custodian, (s) => submitClaim(s, claim.id));

    // The same number and amount, typed differently.
    const typed = await draft(
      {
        floatId: secondFloatId,
        txnDate: D4,
        party: 'Demo Fasteners',
        billNumber: 'df 77',
        amountPaise: 15_000n,
      },
      farhan,
    );
    // A bill that looks already paid goes nowhere without a reason.
    expect(await post(typed.id, farhan)).toMatchObject({
      status: 'needs_reason',
      flags: [{ source: 'expense', match: 'number', ref: submitted.claim.serial }],
    });
    const asked = await post(typed.id, farhan, 'A second box of the same bolts.');
    expect(asked).toMatchObject({
      status: 'sent_for_approval',
      reasons: ['duplicate_bill'],
      flags: [{ source: 'expense', match: 'number', ref: submitted.claim.serial }],
    });
    await approve(accounts, VOUCHER_ENTITY, typed.id);
    const posted = await post(typed.id, farhan);
    expect(posted.status).toBe('posted');
    expect(posted.flags).toHaveLength(1);

    // And the other way round: a claim for a bill the cash box paid says so.
    const later = await as(custodian, (s) => createClaim(s, { purpose: 'Demo bolts again' }));
    const paid = await as(custodian, (s) =>
      addBill(s, later.id, {
        billDate: D4,
        categoryCode: category,
        vendor: 'Demo Fasteners',
        billNumber: 'DF/77',
        description: 'Bolts',
        amountPaise: 15_000n,
      }),
    );
    const seen = await as(custodian, (s) => getClaim(s, later.id));
    expect(seen.bills.find((b) => b.id === paid.id)!.duplicates).toContainEqual(
      expect.objectContaining({ source: 'voucher', match: 'details' }),
    );
    // The voucher's number is told to one who may see its float, and to nobody else.
    const boltsFor = (actor: Actor) =>
      as(actor, (s) =>
        vouchersForClaim(s, {
          sha256: null,
          vendor: 'Demo Fasteners',
          billNumber: 'DF/77',
          billDate: D4,
          amountPaise: 15_000n,
        }),
      );
    expect(await boltsFor(accounts)).toMatchObject([{ mayName: true }]);
    expect(await boltsFor(outsider)).toMatchObject([{ mayName: false }]);

    // The same file on a voucher: matched by what is in it.
    const photo = await draft(
      {
        floatId: secondFloatId,
        txnDate: D4,
        party: 'Somebody Else',
        amountPaise: 9_900n,
      },
      farhan,
    );
    const intent = await as(farhan, (s) => requestBillUpload(s, photo.id, file, deps()));
    await upload(intent);
    // Only petty cash finishes a petty cash bill: the generic document route is refused.
    expect(
      await refusal(() => as(farhan, (s) => completeUpload(s, intent.intentId, deps()))),
    ).toMatch(/moduleOnly/);
    storedUpload(await as(farhan, (s) => completeBillUpload(s, photo.id, intent.intentId, deps())));
    // A save is a confirmation of a reading only when its values were taken.
    const [capture] = await db()
      .select()
      .from(billCaptures)
      .where(eq(billCaptures.ownerId, photo.id));
    await db()
      .insert(billReads)
      .values({
        orgId: t.orgId,
        captureId: capture!.id,
        state: 'done',
        proposed: { vendor: { value: 'Demo Read', confidence: 0.99 } },
        requestedBy: farhan.userId!,
      });
    const confirmedAt = async () =>
      (await db().select().from(billReads).where(eq(billReads.captureId, capture!.id)))[0]!
        .confirmedAt;
    const resave = (fromReading: boolean) =>
      draft(
        {
          floatId: secondFloatId,
          draftId: photo.id,
          txnDate: D4,
          party: 'Somebody Else',
          amountPaise: 9_900n,
          fromReading,
        },
        farhan,
      );
    await resave(false);
    expect(await confirmedAt()).toBeNull();
    await resave(true);
    expect(await confirmedAt()).not.toBeNull();
    // A better photo replaces it.
    const again = await as(farhan, (s) => requestBillUpload(s, photo.id, file, deps()));
    await upload(again);
    storedUpload(await as(farhan, (s) => completeBillUpload(s, photo.id, again.intentId, deps())));
    expect((await post(photo.id, farhan)).status).toBe('needs_reason');
    expect(await post(photo.id, farhan, 'The shop gave one receipt for two.')).toMatchObject({
      status: 'sent_for_approval',
      flags: [{ source: 'expense', match: 'file' }],
    });
  });

  it('hands a float over with both signatures, a count and a second person', async () => {
    const balance = (await float()).balancePaise;
    const input = {
      floatId,
      incomingPersonId: farhanId,
      denominations: count(balance - 3_000n),
    };
    expect(await refusal(() => as(custodian, (s) => startHandover(s, input)))).toMatch(
      /reasonNeeded/,
    );
    // Drafts waiting on approval are settled first.
    const waiting = await db()
      .select({ id: pettyCashDrafts.id })
      .from(pettyCashDrafts)
      .where(
        and(eq(pettyCashDrafts.floatId, floatId), eq(pettyCashDrafts.status, 'awaiting_approval')),
      );
    expect(waiting).toHaveLength(0);
    const { changeId } = await as(custodian, (s) =>
      startHandover(s, { ...input, reason: 'Thirty rupees short at handover' }),
    );
    const frozen = await draft({ txnDate: D4, amountPaise: 100n });
    expect(await refusal(() => post(frozen.id))).toMatch(/handoverOpen/);

    expect(await refusal(() => as(outsider, (s) => signHandover(s, changeId)))).toMatch(/notFound/);
    expect(await as(custodian, (s) => signHandover(s, changeId))).toEqual({ bothSigned: false });
    expect(await refusal(() => as(custodian, (s) => signHandover(s, changeId)))).toMatch(
      /alreadySigned/,
    );
    expect(await as(farhan, (s) => signHandover(s, changeId))).toEqual({ bothSigned: true });
    for (const actor of [custodian, farhan]) {
      expect(await refusal(() => approve(actor, FLOAT_CHANGE_ENTITY, changeId))).not.toBe(
        'NOT REFUSED',
      );
    }
    await approve(director, FLOAT_CHANGE_ENTITY, changeId);
    expect((await float()).custodianPersonId).toBe(farhanId);
    const [change] = await db()
      .select()
      .from(pettyCashChanges)
      .where(eq(pettyCashChanges.id, changeId));
    expect(change).toMatchObject({ custodianPersonId: sameerId, variancePaise: -3_000n });
    // The book is as it was; the old custodian no longer sees it.
    expect((await float()).balancePaise).toBe(balance);
    expect(await refusal(() => post(frozen.id))).toMatch(/notFound|not found/i);
  });

  it('never lets a custodian approve their own money, whatever roles they hold', async () => {
    // Farhan now holds both floats and is given every approving role.
    await grantRole(t, 'manager', 'payroll');
    await grantRole(t, 'manager', 'director');
    const boss = await t.actor('manager');

    const limit = await as(accounts, (s) =>
      proposeLimit(s, { floatId: secondFloatId, limitPaise: 12_000_000n, reason: 'Bigger site' }),
    );
    expect(await refusal(() => approve(boss, FLOAT_CHANGE_ENTITY, limit.changeId))).not.toBe(
      'NOT REFUSED',
    );
    const topUp = await as(accounts, (s) =>
      proposeTopUp(s, { floatId: secondFloatId, amountPaise: 100_000n, reason: 'Month end cash' }),
    );
    expect(await refusal(() => approve(boss, FLOAT_CHANGE_ENTITY, topUp.changeId))).not.toBe(
      'NOT REFUSED',
    );
    const big = await draft(
      { floatId: secondFloatId, txnDate: D4, amountPaise: 2_100_000n, party: 'Demo Rentals' },
      boss,
    );
    expect((await post(big.id, boss)).status).toBe('sent_for_approval');
    expect(await refusal(() => approve(boss, VOUCHER_ENTITY, big.id))).not.toBe('NOT REFUSED');
    const spent = await as(boss, (s) => requestReplenishment(s, secondFloatId));
    expect(await refusal(() => approve(boss, REPLENISHMENT_ENTITY, spent.id))).not.toBe(
      'NOT REFUSED',
    );

    // And the database refuses the custodian as the decider, whatever the code says.
    expect(
      await refusal(() =>
        db()
          .update(pettyCashChanges)
          .set({ status: 'approved', decidedBy: boss.userId, decidedAt: new Date() })
          .where(eq(pettyCashChanges.id, limit.changeId)),
      ),
    ).toMatch(/second user/);
    expect(
      await refusal(() =>
        db()
          .update(pettyCashReplenishments)
          .set({ status: 'approved', decidedBy: boss.userId, decidedAt: new Date() })
          .where(eq(pettyCashReplenishments.id, spent.id)),
      ),
    ).toMatch(/second user/);
    expect(
      await refusal(() =>
        db()
          .update(pettyCashDrafts)
          .set({ status: 'approved', decidedBy: boss.userId, decidedAt: new Date() })
          .where(eq(pettyCashDrafts.id, big.id)),
      ),
    ).toMatch(/second user/);
    expect((await float(secondFloatId)).limitPaise).toBe(10_000_000n);
    await expectSoundBook(secondFloatId);
  });

  it('shows a float to its custodian and to accounts, and to nobody else', async () => {
    for (const actor of [outsider, hr]) {
      expect(await refusal(() => as(actor, (s) => dayToClose(s, secondFloatId)))).toMatch(
        /denied|notFound|not found/i,
      );
    }
    for (const actor of [await t.actor('manager'), accounts, director, admin]) {
      expect(await refusal(() => as(actor, (s) => dayToClose(s, secondFloatId)))).toBe(
        'NOT REFUSED',
      );
    }
    // The former custodian sees neither float.
    for (const id of [floatId, secondFloatId]) {
      expect(await refusal(() => as(custodian, (s) => dayToClose(s, id)))).toMatch(/notFound/);
    }
    expect(await refusal(() => openFloat('AMD1', farhanId, 100n, 200n))).toMatch(/overFloatLimit/);
  });

  it('hands over from a custodian who can no longer sign, and applies a change once', async () => {
    await db().update(users).set({ status: 'disabled' }).where(eq(users.id, farhan.userId!));
    const balance = (await float()).balancePaise;
    const input = { floatId, incomingPersonId: sameerId, denominations: count(balance) };
    expect(await refusal(() => as(accounts, (s) => startHandover(s, input)))).toMatch(
      /absentReason/,
    );
    const { changeId } = await as(accounts, (s) =>
      startHandover(s, { ...input, reason: 'Farhan has left the company' }),
    );
    expect(await as(custodian, (s) => signHandover(s, changeId))).toEqual({ bothSigned: true });
    await approve(director, FLOAT_CHANGE_ENTITY, changeId);
    expect((await float()).custodianPersonId).toBe(sameerId);

    // The earlier handover to Farhan was applied; the database will not take it a second time.
    const [earlier] = await db()
      .select({ id: pettyCashChanges.id })
      .from(pettyCashChanges)
      .where(
        and(
          eq(pettyCashChanges.floatId, floatId),
          eq(pettyCashChanges.kind, 'handover'),
          eq(pettyCashChanges.proposedCustodianPersonId, farhanId),
        ),
      );
    expect(
      await refusal(() =>
        db()
          .update(pettyCashFloats)
          .set({ custodianPersonId: farhanId, appliedChangeId: earlier!.id })
          .where(eq(pettyCashFloats.id, floatId)),
      ),
    ).toMatch(/approved change/);
  });
});
