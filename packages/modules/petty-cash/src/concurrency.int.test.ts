import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import {
  pettyCashChanges,
  pettyCashDayCloses,
  pettyCashFloats,
  pettyCashReplenishments,
} from '@solarhr/db';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  FLOAT_CHANGE_ENTITY,
  cancelHandover,
  closeDay,
  postDraft,
  proposeCallOff,
  proposeTopUp,
  receiveCash,
  requestReplenishment,
  saveDraft,
  setPettyCashClockOverride,
  startHandover,
  type DraftInput,
} from './index';
import {
  approveAs,
  latestRequest,
  openActiveFloat,
  overlap,
  personOf,
  seedPettyCashForTest,
  someCategory,
} from './testing';

/*
 * Two people at once. In each case one transaction does its work and is held open, the other starts
 * and is seen waiting for it, and only then is the first let go.
 */

const gate = await databaseTestGate();
const D1 = '2026-06-01';

describe.skipIf(!gate.available)('petty cash, two at once', () => {
  let t: SeededTestDatabase;
  let accounts: Actor;
  let director: Actor;
  let sameer: Actor;
  let farhan: Actor;
  let farhanId: string;
  let category: string;
  let first: string;
  let second: string;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>): Promise<R> =>
    withScope(t.client.db, actor, work);
  const draft = (actor: Actor, floatId: string, over: Partial<DraftInput> = {}) =>
    as(actor, (s) =>
      saveDraft(s, {
        floatId,
        type: 'payment',
        txnDate: D1,
        party: 'Demo Cabs',
        purpose: 'Cab to the site',
        categoryCode: category,
        amountPaise: 1_000n,
        ...over,
      }),
    );
  const balance = async (floatId: string) =>
    (await t.client.db.select().from(pettyCashFloats).where(eq(pettyCashFloats.id, floatId)))[0]!
      .balancePaise;
  const reasonOf = (result: PromiseSettledResult<unknown>) =>
    result.status === 'rejected' ? String((result.reason as Error).message) : 'fulfilled';
  /** The count that matches `paise`, in one-rupee coins and loose paise. */
  const count = (paise: bigint) => ({ '100': Number(paise / 100n), '1': Number(paise % 100n) });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPettyCashForTest(t);
    setPettyCashClockOverride(() => new Date(`${D1}T10:00:00+05:30`));
    accounts = await t.actor('payroll');
    director = await t.actor('director');
    sameer = await t.actor('employee');
    farhan = await t.actor('manager');
    farhanId = await personOf(t, 'manager');
    category = await someCategory(t);
    const open = async (code: string, custodian: Actor, userKey: string) =>
      (
        await openActiveFloat(t, {
          accounts,
          director,
          custodian,
          custodianPersonId: await personOf(t, userKey),
          code,
          limitPaise: 1_000_000n,
          openingPaise: 500_000n,
        })
      ).floatId;
    first = await open('TWO1', sameer, 'employee');
    second = await open('TWO2', farhan, 'manager');
  }, 600_000);

  afterAll(async () => {
    setPettyCashClockOverride(null);
    await t?.drop();
  });

  it('posts one bill once when two floats post it together', async () => {
    const mine = await draft(sameer, first, { billNumber: 'TWO/1' });
    const theirs = await draft(farhan, second, { billNumber: 'two-1' });
    const [a, b] = await overlap(
      t,
      { actor: sameer, work: (s) => postDraft(s, mine.id) },
      () =>
        as(farhan, (s) => postDraft(s, theirs.id, { duplicateReason: 'Two offices, one bill.' })),
      'pg_advisory_xact_lock',
    );
    expect(a).toMatchObject({ status: 'fulfilled', value: { status: 'posted' } });
    expect(b).toMatchObject({
      status: 'fulfilled',
      value: { status: 'sent_for_approval', reasons: ['duplicate_bill'] },
    });
  });

  it('asks for one replenishment when two ask together', async () => {
    const [a, b] = await overlap(
      t,
      { actor: sameer, work: (s) => requestReplenishment(s, first) },
      () => as(accounts, (s) => requestReplenishment(s, first)),
    );
    expect(a.status).toBe('fulfilled');
    expect(reasonOf(b)).toMatch(/replenishmentOpen/);
    const rows = await t.client.db
      .select()
      .from(pettyCashReplenishments)
      .where(eq(pettyCashReplenishments.floatId, first));
    expect(rows).toHaveLength(1);
  });

  it('refuses a voucher that meets a handover being started', async () => {
    const waiting = await draft(sameer, first);
    const counted = count(await balance(first));
    const [a, b] = await overlap(
      t,
      {
        actor: sameer,
        work: (s) =>
          startHandover(s, { floatId: first, incomingPersonId: farhanId, denominations: counted }),
      },
      () => as(sameer, (s) => postDraft(s, waiting.id)),
    );
    expect(a.status).toBe('fulfilled');
    expect(reasonOf(b)).toMatch(/handoverOpen/);
    if (a.status === 'fulfilled') {
      await as(sameer, (s) => cancelHandover(s, a.value.changeId));
    }
  });

  it('closes a day with the voucher it had to wait for', async () => {
    const last = await draft(sameer, first, { amountPaise: 2_000n });
    const counted = count((await balance(first)) - 2_000n);
    const [a, b] = await overlap(t, { actor: sameer, work: (s) => postDraft(s, last.id) }, () =>
      as(sameer, (s) => closeDay(s, { floatId: first, day: D1, denominations: counted })),
    );
    expect(a.status).toBe('fulfilled');
    expect(b).toMatchObject({ status: 'fulfilled', value: { variancePaise: 0n } });
    const [close] = await t.client.db
      .select()
      .from(pettyCashDayCloses)
      .where(eq(pettyCashDayCloses.floatId, first));
    expect(close!.closingPaise).toBe(await balance(first));
  });

  it('refuses a voucher that waited for its day to be closed', async () => {
    const late = await draft(farhan, second);
    const counted = count(await balance(second));
    const [a, b] = await overlap(
      t,
      {
        actor: farhan,
        work: (s) => closeDay(s, { floatId: second, day: D1, denominations: counted }),
      },
      () => as(farhan, (s) => postDraft(s, late.id)),
    );
    expect(a.status).toBe('fulfilled');
    expect(reasonOf(b)).toMatch(/dayClosed/);
  });

  /** A float with an approved top-up not yet received, and the call-off of it waiting. */
  const calledOffTopUp = async (code: string) => {
    const floatId = (
      await openActiveFloat(t, {
        accounts,
        director,
        custodian: sameer,
        custodianPersonId: await personOf(t, 'employee'),
        code,
        limitPaise: 1_000_000n,
        openingPaise: 500_000n,
      })
    ).floatId;
    const { changeId } = await as(accounts, (s) =>
      proposeTopUp(s, { floatId, amountPaise: 100_000n, reason: 'Month end cash' }),
    );
    await approveAs(t, director, FLOAT_CHANGE_ENTITY, changeId);
    const off = await as(accounts, (s) =>
      proposeCallOff(s, { floatId, changeId, reason: 'The cash was never drawn' }),
    );
    const request = await latestRequest(t, FLOAT_CHANGE_ENTITY, off.changeId);
    return { floatId, changeId, requestId: request.id };
  };
  const changeOf = async (id: string) =>
    (await t.client.db.select().from(pettyCashChanges).where(eq(pettyCashChanges.id, id)))[0]!;

  it('keeps cash that was received while its call-off was being approved', async () => {
    const race = await calledOffTopUp('RACE1');
    const [a, b] = await overlap(
      t,
      { actor: sameer, work: (s) => receiveCash(s, race.changeId) },
      () => as(director, (s) => approveRequest(s, race.requestId, { comment: null })),
    );
    expect(a.status).toBe('fulfilled');
    expect(reasonOf(b)).toMatch(/notCallable/);
    expect((await changeOf(race.changeId)).status).toBe('approved');
    expect(await balance(race.floatId)).toBe(600_000n);
  });

  it('refuses a receipt that waited for its call-off to be approved', async () => {
    const race = await calledOffTopUp('RACE2');
    const [a, b] = await overlap(
      t,
      {
        actor: director,
        work: (s) => approveRequest(s, race.requestId, { comment: null }),
      },
      () => as(sameer, (s) => receiveCash(s, race.changeId)),
    );
    expect(a.status).toBe('fulfilled');
    expect(reasonOf(b)).toMatch(/notApproved/);
    expect((await changeOf(race.changeId)).status).toBe('called_off');
    expect(await balance(race.floatId)).toBe(500_000n);
  });

  it('counts a handover against the book a voucher it waited for has left', async () => {
    const floatId = (
      await openActiveFloat(t, {
        accounts,
        director,
        custodian: sameer,
        custodianPersonId: await personOf(t, 'employee'),
        code: 'RACE3',
        limitPaise: 1_000_000n,
        openingPaise: 500_000n,
      })
    ).floatId;
    const last = await draft(sameer, floatId, { amountPaise: 2_000n });
    const counted = count(498_000n);
    const [a, b] = await overlap(t, { actor: sameer, work: (s) => postDraft(s, last.id) }, () =>
      as(sameer, (s) =>
        startHandover(s, { floatId, incomingPersonId: farhanId, denominations: counted }),
      ),
    );
    expect(a.status).toBe('fulfilled');
    expect(b.status).toBe('fulfilled');
    if (b.status === 'fulfilled') {
      expect(await changeOf(b.value.changeId)).toMatchObject({
        bookPaise: 498_000n,
        variancePaise: 0n,
      });
    }
  });
});
