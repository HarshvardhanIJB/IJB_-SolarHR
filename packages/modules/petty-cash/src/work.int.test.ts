import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests, locations } from '@solarhr/db';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  FLOAT_CHANGE_ENTITY,
  pettyCashWork,
  postDraft,
  proposeFloat,
  receiveCash,
  saveDraft,
  setPettyCashClockOverride,
} from './index';
import { personOf, seedPettyCashForTest, someCategory } from './testing';

/*
 * What waits on a custodian is loaded apart from the home's own request. Its query count is fixed:
 * more floats, open days and items waiting never add a query.
 */

const gate = await databaseTestGate();
const pin = (day: string) => setPettyCashClockOverride(() => new Date(`${day}T10:00:00+05:30`));

describe.skipIf(!gate.available)('petty cash waiting on a custodian', () => {
  let t: SeededTestDatabase;
  let accounts: Actor;
  let director: Actor;
  let custodian: Actor;
  let category: string;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>): Promise<R> =>
    withScope(t.client.db, actor, work);

  const openFloat = async (code: string) => {
    const [location] = await t.client.db
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, t.orgId), eq(locations.legalEntityId, t.id('entity:DHE'))))
      .limit(1);
    const made = await as(accounts, async (s) =>
      proposeFloat(s, {
        code,
        name: `${code} site office`,
        legalEntityId: t.id('entity:DHE'),
        locationId: location!.id,
        custodianPersonId: await personOf(t, 'employee'),
        limitPaise: 1_000_000n,
        openingPaise: 500_000n,
      }),
    );
    const [request] = await t.client.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.entityType, FLOAT_CHANGE_ENTITY),
          eq(approvalRequests.entityId, made.changeId),
        ),
      )
      .orderBy(desc(approvalRequests.createdAt));
    await as(director, (s) => approveRequest(s, request!.id, { comment: null }));
    return made;
  };

  const spendOn = (floatId: string, day: string) =>
    as(custodian, async (s) => {
      const draft = await saveDraft(s, {
        floatId,
        type: 'payment',
        txnDate: day,
        party: 'Demo Cabs',
        purpose: 'Cab to the site',
        categoryCode: category,
        amountPaise: 1_000n,
      });
      await postDraft(s, draft.id);
    });

  /** The statements one load sends, and what it answered. */
  const load = async () => {
    const original = pg.Client.prototype.query;
    let queries = 0;
    pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
      queries += 1;
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof original;
    try {
      const work = await as(custodian, (s) => pettyCashWork(s));
      return { queries, work };
    } finally {
      pg.Client.prototype.query = original;
    }
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPettyCashForTest(t);
    accounts = await t.actor('payroll');
    director = await t.actor('director');
    custodian = await t.actor('employee');
    category = await someCategory(t);
    pin('2026-06-01');
  }, 600_000);

  afterAll(async () => {
    setPettyCashClockOverride(null);
    await t?.drop();
  });

  it('says what waits, with the same number of queries for one row or many', async () => {
    const first = await openFloat('WRK1');
    await as(custodian, (s) => receiveCash(s, first.changeId));
    await openFloat('WRK2');
    pin('2026-06-02');
    const before = await load();
    expect(before.work).toMatchObject({ receive: { count: 1 }, close: { count: 1 } });

    // A second float with an open day, and two more floats with cash to receive.
    const third = await openFloat('WRK3');
    await as(custodian, (s) => receiveCash(s, third.changeId));
    await spendOn(third.floatId, '2026-06-02');
    await openFloat('WRK4');
    await openFloat('WRK5');
    pin('2026-06-03');
    const after = await load();
    expect(after.work).toMatchObject({
      receive: { count: 3 },
      close: { count: 2, oldest: '2026-06-01' },
    });
    expect(before.queries).toBeGreaterThan(3);
    expect(after.queries).toBe(before.queries);
  });

  it('asks nothing of someone who holds no float', async () => {
    const work = await as(accounts, (s) => pettyCashWork(s));
    expect(work).toEqual({ close: null, receive: null, post: null, sign: null });
  });
});
