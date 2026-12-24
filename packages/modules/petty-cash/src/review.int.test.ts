import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalAssignments,
  auditLog,
  documentUploadIntents,
  notifications,
  pettyCashChanges,
  pettyCashDayCloses,
  pettyCashDrafts,
  pettyCashFloats,
  pettyCashReplenishments,
  pettyCashSettings,
  pettyCashVouchers,
  sequenceFormats,
} from '@solarhr/db';
import {
  reassignApproval,
  runSlaSweep,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { grantRole } from '@solarhr/module-attendance/testing';
import {
  FLOAT_CHANGE_ENTITY,
  REPLENISHMENT_ENTITY,
  SETTINGS_ENTITY,
  VARIANCE_ENTITY,
  VOUCHER_SEQUENCE_KIND,
  closeDay,
  completeBillUpload,
  floatDetail,
  postDraft,
  proposeCallOff,
  proposeFloat,
  proposeLimit,
  proposeSettings,
  proposeTopUp,
  receiveCash,
  receiveReplenishment,
  requestBillUpload,
  requestReplenishment,
  saveDraft,
  setPettyCashClockOverride,
  signHandover,
  startHandover,
  type DraftInput,
} from './index';
import {
  approveAs,
  latestRequest,
  openActiveFloat,
  personOf,
  seedPettyCashForTest,
  someCategory,
} from './testing';

/*
 * What the review before merge asked to be shut, one case each, on floats of their own.
 */

const gate = await databaseTestGate();
const D1 = '2026-06-01';
const pin = (day: string) => setPettyCashClockOverride(() => new Date(`${day}T10:00:00+05:30`));

describe.skipIf(!gate.available)('petty cash, after review', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let accounts: Actor;
  let director: Actor;
  let sameer: Actor;
  let farhan: Actor;
  let admin: Actor;
  let sameerId: string;
  let farhanId: string;
  let directorId: string;
  let category: string;

  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>): Promise<R> =>
    withScope(db(), actor, work);
  /** The words of a refusal, the database's own included. */
  const refusal = async (work: () => Promise<unknown>): Promise<string> => {
    try {
      await work();
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return e.cause?.message ?? e.message;
    }
  };
  const approve = (actor: Actor, entityType: string, id: string) =>
    approveAs(t, actor, entityType, id);
  const count = (paise: bigint) => ({ '100': Number(paise / 100n), '1': Number(paise % 100n) });
  const float = async (id: string) =>
    (await db().select().from(pettyCashFloats).where(eq(pettyCashFloats.id, id)))[0]!;
  const open = async (
    code: string,
    custodian: Actor,
    custodianPersonId: string,
    openingPaise: bigint,
    limitPaise = 1_000_000n,
    approver = director,
  ) =>
    (
      await openActiveFloat(t, {
        accounts,
        director: approver,
        custodian,
        custodianPersonId,
        code,
        limitPaise,
        openingPaise,
      })
    ).floatId;
  const draft = (actor: Actor, floatId: string, over: Partial<DraftInput> = {}) =>
    as(actor, (s) =>
      saveDraft(s, {
        floatId,
        type: 'payment',
        txnDate: D1,
        party: 'Demo Cabs',
        purpose: 'Cab to the site',
        categoryCode: category,
        amountPaise: 100_000n,
        ...over,
      }),
    );
  const pay = async (actor: Actor, floatId: string, over: Partial<DraftInput> = {}) => {
    const made = await draft(actor, floatId, over);
    const result = await as(actor, (s) => postDraft(s, made.id));
    if (result.status !== 'posted') throw new Error(`not posted: ${result.reasons.join()}`);
    return result;
  };

  beforeAll(async () => {
    storage = await createTestObjectStore();
    t = await createSeededTestDatabase();
    await seedPettyCashForTest(t);
    pin(D1);
    accounts = await t.actor('payroll');
    director = await t.actor('director');
    sameer = await t.actor('employee');
    farhan = await t.actor('manager');
    admin = await t.actor('admin');
    sameerId = await personOf(t, 'employee');
    farhanId = await personOf(t, 'manager');
    directorId = await personOf(t, 'director');
    category = await someCategory(t);
  }, 600_000);

  afterAll(async () => {
    setPettyCashClockOverride(null);
    await storage?.cleanup();
    await t?.drop();
  });

  it('calls off a replenishment that never arrived, never by the custodian alone', async () => {
    const floatId = await open('CALL', sameer, sameerId, 500_000n);
    await pay(sameer, floatId);
    const asked = await as(sameer, (s) => requestReplenishment(s, floatId));
    await approve(accounts, REPLENISHMENT_ENTITY, asked.id);

    // Without a decided call-off the database keeps it.
    expect(
      await refusal(() =>
        db()
          .update(pettyCashReplenishments)
          .set({ status: 'called_off' })
          .where(eq(pettyCashReplenishments.id, asked.id)),
      ),
    ).toBe('petty_cash: this replenishment cannot move there');
    const off = { floatId, replenishmentId: asked.id, reason: 'The bank transfer failed' };
    expect(await refusal(() => as(sameer, (s) => proposeCallOff(s, off)))).toMatch(/accessDenied/);
    const { changeId } = await as(accounts, (s) => proposeCallOff(s, off));
    expect(await refusal(() => as(accounts, (s) => proposeCallOff(s, off)))).toMatch(
      /callOffWaiting/,
    );
    expect(await refusal(() => approve(sameer, FLOAT_CHANGE_ENTITY, changeId))).not.toBe(
      'NOT REFUSED',
    );
    await approve(director, FLOAT_CHANGE_ENTITY, changeId);

    expect(await refusal(() => as(sameer, (s) => receiveReplenishment(s, asked.id)))).toMatch(
      /notApproved/,
    );
    // What it held is free: the same vouchers are asked again.
    const again = await as(sameer, (s) => requestReplenishment(s, floatId));
    expect(again.amountPaise).toBe(asked.amountPaise);
    expect((await float(floatId)).balancePaise).toBe(400_000n);
  });

  it('calls off a top-up that never arrived, and gives its room back', async () => {
    const floatId = await open('TOPX', sameer, sameerId, 500_000n);
    const topUp = { floatId, amountPaise: 500_000n, reason: 'Month end cash' };
    const { changeId } = await as(accounts, (s) => proposeTopUp(s, topUp));
    await approve(director, FLOAT_CHANGE_ENTITY, changeId);
    expect(
      await refusal(() => as(accounts, (s) => proposeTopUp(s, { ...topUp, amountPaise: 100n }))),
    ).toMatch(/overFloatLimit/);
    const off = await as(accounts, (s) =>
      proposeCallOff(s, { floatId, changeId, reason: 'The cash was never drawn' }),
    );
    await approve(director, FLOAT_CHANGE_ENTITY, off.changeId);
    expect(await refusal(() => as(sameer, (s) => receiveCash(s, changeId)))).toMatch(/notApproved/);
    expect((await float(floatId)).balancePaise).toBe(500_000n);
    await as(accounts, (s) => proposeTopUp(s, topUp));
  });

  it('checks the limit again when it is approved, not only when it was asked', async () => {
    const floatId = await open('LIM', sameer, sameerId, 200_000n);
    const lower = await as(accounts, (s) =>
      proposeLimit(s, { floatId, limitPaise: 500_000n, reason: 'A smaller site now' }),
    );
    // Fits the old limit, which is still the float's.
    const topUp = await as(accounts, (s) =>
      proposeTopUp(s, { floatId, amountPaise: 700_000n, reason: 'Month end cash' }),
    );
    await approve(director, FLOAT_CHANGE_ENTITY, topUp.changeId);
    expect(await refusal(() => approve(director, FLOAT_CHANGE_ENTITY, lower.changeId))).toMatch(
      /limitBelowHeld/,
    );
    expect((await float(floatId)).limitPaise).toBe(1_000_000n);
  });

  it('keeps numbers and balances when the financial year’s start month is changed', async () => {
    const floatId = await open('YEAR', sameer, sameerId, 500_000n);
    const before = await pay(sameer, floatId);
    expect(before.label).toBe('YEAR/26-27/0002');
    const month = (value: number) =>
      db()
        .update(sequenceFormats)
        .set({ yearStartMonth: value })
        .where(eq(sequenceFormats.kind, VOUCHER_SEQUENCE_KIND));
    await month(7);
    // The float keeps the year it was opened with; only a float opened now takes the new one.
    expect((await pay(sameer, floatId)).label).toBe('YEAR/26-27/0003');
    expect((await float(floatId)).balancePaise).toBe(300_000n);
    const later = await open('YEARJ', sameer, sameerId, 500_000n);
    expect((await pay(sameer, later)).label).toBe('YEARJ/25-26/0002');
    await month(4);
  });

  it('never lets a custodian ask for money or limits of their own float', async () => {
    await grantRole(t, 'manager', 'payroll');
    const boss = await t.actor('manager');
    const floatId = await open('OWN', boss, farhanId, 500_000n);
    for (const ask of [
      () => as(boss, (s) => proposeTopUp(s, { floatId, amountPaise: 100n, reason: 'My own cash' })),
      () =>
        as(boss, (s) =>
          proposeLimit(s, { floatId, limitPaise: 2_000_000n, reason: 'My own limit' }),
        ),
      () =>
        as(boss, (s) =>
          proposeSettings(s, {
            voucherLimitPaise: 9_000_000n,
            varianceReviewPaise: 10_000n,
            duplicateNeedsApproval: true,
            backdateLimitDays: 30,
            reason: 'No approval for my payments',
          }),
        ),
      () =>
        as(boss, (s) =>
          proposeFloat(s, {
            code: 'MINE',
            name: 'My own float',
            legalEntityId: t.id('entity:DHE'),
            locationId: t.id('location:PUN-HO'),
            custodianPersonId: farhanId,
            limitPaise: 100n,
            openingPaise: 100n,
          }),
        ),
    ]) {
      expect(await refusal(ask)).toMatch(/custodianCannotAsk/);
    }
    // Whatever the code, the database refuses the custodian as the one who asks.
    expect(
      await refusal(() =>
        db()
          .insert(pettyCashChanges)
          .values({
            orgId: t.orgId,
            floatId,
            kind: 'topup',
            legalEntityId: t.id('entity:DHE'),
            custodianPersonId: farhanId,
            amountPaise: 100n,
            requestedBy: farhan.userId!,
          }),
      ),
    ).toBe('petty_cash: a custodian does not ask for money or limits of their own float');
  });

  it('routes a limits change past a director who holds a float', async () => {
    await open('DIR', director, directorId, 500_000n, 1_000_000n, admin);
    const { changeId } = await as(accounts, (s) =>
      proposeSettings(s, {
        voucherLimitPaise: 500_000n,
        varianceReviewPaise: 10_000n,
        duplicateNeedsApproval: true,
        backdateLimitDays: 45,
        reason: 'Sites post their vouchers late',
      }),
    );
    expect(await refusal(() => approve(director, SETTINGS_ENTITY, changeId))).toMatch(
      /approvals\.(subjectChecker|notAnApprover)/,
    );
    // It did not stick: nobody else holding the role, it went to the administrator.
    await approve(admin, SETTINGS_ENTITY, changeId);
    const [settings] = await db().select().from(pettyCashSettings);
    expect(settings!.backdateLimitDays).toBe(45);
  });

  it('treats the new custodian as subject of what waits on the float, and audits drafts', async () => {
    const floatId = await open('VAR', sameer, sameerId, 500_000n);
    const short = await as(sameer, (s) =>
      closeDay(s, {
        floatId,
        day: D1,
        denominations: count(480_000n),
        reason: 'Two hundred rupees short',
      }),
    );
    expect(short.reviewStatus).toBe('pending');
    const left = await draft(sameer, floatId);
    const { changeId } = await as(sameer, (s) =>
      startHandover(s, {
        floatId,
        incomingPersonId: farhanId,
        denominations: count(500_000n),
      }),
    );
    await as(sameer, (s) => signHandover(s, changeId));
    await as(await t.actor('manager'), (s) => signHandover(s, changeId));
    await approve(director, FLOAT_CHANGE_ENTITY, changeId);

    // Farhan holds the accounts role, and now the float: the earlier day is not theirs to accept.
    const boss = await t.actor('manager');
    expect(await refusal(() => approve(boss, VARIANCE_ENTITY, short.id))).toMatch(
      /approvals\.(subjectChecker|notAnApprover)/,
    );
    await approve(accounts, VARIANCE_ENTITY, short.id);
    const [close] = await db()
      .select()
      .from(pettyCashDayCloses)
      .where(eq(pettyCashDayCloses.id, short.id));
    expect(close!.reviewStatus).toBe('accepted');

    const [dropped] = await db()
      .select()
      .from(pettyCashDrafts)
      .where(eq(pettyCashDrafts.id, left.id));
    expect(dropped!.status).toBe('discarded');
    const written = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'pettycash.draft.discard'), eq(auditLog.entityId, left.id)));
    expect(written).toHaveLength(1);
  });

  it('bounds how far back a voucher is dated, and warns by the day it is posted too', async () => {
    pin('2026-04-02');
    const floatId = await open('DATE', sameer, sameerId, 2_000_000n, 5_000_000n);
    await as(sameer, (s) =>
      closeDay(s, { floatId, day: '2026-04-02', denominations: count(2_000_000n) }),
    );
    pin(D1);
    // Before the float had cash, and further back than the setting allows.
    for (const txnDate of ['2026-04-01', '2026-04-10']) {
      expect(await refusal(() => draft(sameer, floatId, { txnDate }))).toMatch(/tooFarBack/);
    }
    const movers = { party: 'Demo Movers', amountPaise: 500_000n };
    expect((await pay(sameer, floatId, { ...movers, txnDate: '2026-05-20' })).cashLimit).toBeNull();
    expect((await pay(sameer, floatId, { ...movers, txnDate: '2026-05-25' })).cashLimit).toBeNull();
    // Each stated day is under the limit; together they were paid on one day.
    expect((await pay(sameer, floatId, { ...movers, txnDate: D1 })).cashLimit).toMatchObject({
      limitPaise: 1_000_000n,
    });
  });

  it('makes only an upload asked for a draft its bill', async () => {
    const floatId = await open('FILE', sameer, sameerId, 500_000n);
    const mine = await draft(sameer, floatId);
    const other = await draft(sameer, floatId);
    const deps = { store: storage.store };
    const ticket = await as(sameer, (s) =>
      requestBillUpload(
        s,
        mine.id,
        { fileName: 'bill.png', mediaType: 'image/png', sizeBytes: 8 },
        deps,
      ),
    );
    const [intent] = await db()
      .select()
      .from(documentUploadIntents)
      .where(eq(documentUploadIntents.id, ticket.intentId));
    await storage.store.put(intent!.storageKey, Buffer.from('89504e470d0a1a0a', 'hex'), {
      contentType: 'image/png',
    });
    expect(
      await refusal(() =>
        as(sameer, (s) => completeBillUpload(s, other.id, ticket.intentId, deps)),
      ),
    ).toMatch(/pettycash\.notFound/);
  });

  it('holds in the database what needs no user path to break', async () => {
    const floatId = await open('HOLD', sameer, sameerId, 500_000n);
    const [pending] = await db()
      .select({ id: pettyCashChanges.id })
      .from(pettyCashChanges)
      .where(and(eq(pettyCashChanges.kind, 'limit'), eq(pettyCashChanges.status, 'pending')))
      .orderBy(desc(pettyCashChanges.createdAt))
      .limit(1);
    // A decision nobody made through the approval engine.
    expect(
      await refusal(() =>
        db()
          .update(pettyCashChanges)
          .set({ status: 'approved', decidedBy: director.userId, decidedAt: new Date() })
          .where(eq(pettyCashChanges.id, pending!.id)),
      ),
    ).toBe('petty_cash: no approval request stands behind this decision');
    // A settings row the application would write itself.
    expect(
      await refusal(() =>
        as(admin, (s) =>
          s.tx
            .insert(pettyCashSettings)
            .values({ orgId: t.orgId, voucherLimitPaise: 1n, varianceReviewPaise: 1n }),
        ),
      ),
    ).toMatch(/permission denied/);
    // A voucher written by somebody who does not hold the cash.
    const made = await draft(sameer, floatId);
    expect(
      await refusal(() =>
        as(accounts, (s) =>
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
            postedBy: accounts.userId!,
          }),
        ),
      ),
    ).toBe('petty_cash: only the custodian posts a voucher or confirms cash');
  });

  it('lets one call-off wait per float, tells the custodian, and refuses one after receipt', async () => {
    const floatId = await open('TWOOFF', sameer, sameerId, 200_000n);
    await pay(sameer, floatId);
    const asked = await as(sameer, (s) => requestReplenishment(s, floatId));
    await approve(accounts, REPLENISHMENT_ENTITY, asked.id);
    const topUp = await as(accounts, (s) =>
      proposeTopUp(s, { floatId, amountPaise: 300_000n, reason: 'Month end cash' }),
    );
    await approve(director, FLOAT_CHANGE_ENTITY, topUp.changeId);
    const off = await as(accounts, (s) =>
      proposeCallOff(s, { floatId, replenishmentId: asked.id, reason: 'The transfer failed' }),
    );
    const other = { floatId, changeId: topUp.changeId, reason: 'The cash was never drawn' };
    expect(await refusal(() => as(accounts, (s) => proposeCallOff(s, other)))).toMatch(
      /callOffWaiting/,
    );
    // Nor is the button offered while one waits.
    const waiting = await as(accounts, (s) => floatDetail(s, floatId));
    expect(waiting.callOffChanges).toEqual([]);
    expect(waiting.callOffReplenishment).toBe(false);

    await approve(director, FLOAT_CHANGE_ENTITY, off.changeId);
    const told = await db()
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, sameer.userId!),
          eq(notifications.eventKey, 'pettycash.cash.called_off'),
        ),
      );
    expect(told.map((n) => n.body).join(' ')).toContain('replenishment for float TWOOFF');

    await as(sameer, (s) => receiveCash(s, topUp.changeId));
    expect(await refusal(() => as(accounts, (s) => proposeCallOff(s, other)))).toMatch(
      /notCallable/,
    );
  });

  it('leaves a request with nobody after a handover until an administrator reassigns it', async () => {
    await grantRole(t, 'manager', 'payroll');
    const floatId = await open('STUCK', sameer, sameerId, 500_000n);
    await pay(sameer, floatId);
    // Accounts asks, so the only other accounts holder is the one who can decide: Farhan.
    const asked = await as(accounts, (s) => requestReplenishment(s, floatId));
    const { changeId } = await as(sameer, (s) =>
      startHandover(s, { floatId, incomingPersonId: farhanId, denominations: count(400_000n) }),
    );
    await as(sameer, (s) => signHandover(s, changeId));
    await as(await t.actor('manager'), (s) => signHandover(s, changeId));
    await approve(director, FLOAT_CHANGE_ENTITY, changeId);

    const boss = await t.actor('manager');
    expect(await refusal(() => approve(boss, REPLENISHMENT_ENTITY, asked.id))).toMatch(
      /approvals\.(subjectChecker|notAnApprover)/,
    );
    // The engine's sweep looks only at the subject stored on a request, so it does not move this one.
    await runSlaSweep(db(), { now: new Date() });
    const request = await latestRequest(t, REPLENISHMENT_ENTITY, asked.id);
    const held = await db()
      .select()
      .from(approvalAssignments)
      .where(
        and(
          eq(approvalAssignments.requestId, request.id),
          eq(approvalAssignments.status, 'pending'),
        ),
      );
    expect(held.map((a) => a.approverId)).toEqual([farhan.userId]);

    await as(admin, (s) =>
      reassignApproval(s, { requestId: request.id, toUserId: director.userId! }),
    );
    await approve(director, REPLENISHMENT_ENTITY, asked.id);
    const [row] = await db()
      .select()
      .from(pettyCashReplenishments)
      .where(eq(pettyCashReplenishments.id, asked.id));
    expect(row!.status).toBe('approved');
  });
});
