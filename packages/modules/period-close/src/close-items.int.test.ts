import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { approvalRequests } from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import {
  SOURCE_FAILED,
  periodsFor,
  preCloseChecks,
  prepareClose,
  registerCloseItemSource,
  setPeriodCloseClockOverride,
  signOff,
  type CloseItemSource,
} from './index';
import {
  addEmployeeLogin,
  addWorkedDay,
  createTeamFixture,
  seedPeriodCloseForTest,
  TEST_PERIOD,
  workingDays,
  type TeamFixture,
} from './testing';

/*
 * A source of open items registered by another module: the close waits for it. A fake source stands
 * in for one, on a period that is otherwise ready to close. Every date is fixed and the clocks are
 * pinned to 28 October 2026, 10:00 in India.
 */

const gate = await databaseTestGate();
const NOW = new Date(zonedMs('2026-10-28', '10:00', 'Asia/Kolkata'));
const pin = (fn: (() => Date) | null) => {
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
};

describe.skipIf(!gate.available)('close item sources (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let periodId: string;
  let remove: () => void = () => undefined;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const source = (items: CloseItemSource['items']) => {
    remove = registerCloseItemSource({ key: 'fake_open', messageKey: 'test.fake', items });
  };
  const checks = () => as(hr, (s) => preCloseChecks(s, { periodId }, { now: NOW }));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    registerLeaveSeams();
    pin(() => NOW);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPI' });
    const login: Record<string, Actor> = {};
    for (const key of ['director', 'head', 'lead'] as const)
      login[key] = await addEmployeeLogin(t, {
        name: fx.names[key],
        personId: fx.persons[key],
        roleKey: 'hiring_manager',
      });
    hr = await t.actor('hradmin');
    for (const key of ['director', 'head', 'lead', 'asha', 'bala', 'chetan', 'dev'] as const)
      for (const date of workingDays(TEST_PERIOD.from, TEST_PERIOD.to, ['2026-10-02'])) {
        if (key === 'chetan' && date < '2026-10-12') continue;
        await addWorkedDay(t.client.db, t.orgId, fx.persons[key], date);
      }
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
    for (const key of ['lead', 'head', 'director'])
      await as(login[key]!, (s) => signOff(s, { periodId }, { now: NOW }));
    await as(hr, (s) => signOff(s, { periodId, groupKey: 'hr' }, { now: NOW }));
  }, 300_000);
  afterAll(async () => {
    remove();
    pin(null);
    await t?.drop();
  });

  it('blocks the close while the source returns items, naming the person and day', async () => {
    let asked: { from: string; to: string; personIds: readonly string[] } | undefined;
    source(async (_s, query) => {
      asked = query;
      return [{ personId: fx.persons.asha, date: '2026-10-14' }];
    });
    const result = await checks();
    expect(asked).toMatchObject({ from: TEST_PERIOD.from, to: TEST_PERIOD.to });
    expect(asked!.personIds).toHaveLength(7);
    expect(result.checks.find((c) => c.key === 'fake_open')).toMatchObject({
      messageKey: 'test.fake',
      blocking: true,
      count: 1,
      items: [{ personId: fx.persons.asha, personName: fx.names.asha, date: '2026-10-14' }],
    });
    expect(result).toMatchObject({ blocking: 1, canPrepare: false });
    await expect(as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }))).rejects.toThrow();
  });

  it('blocks and says so when the source cannot be run, never passing silently', async () => {
    source(async (s) => {
      // A failing query inside the source must not take the other checks down with it.
      await s.tx.execute(sql`select 1 / 0`);
      return [];
    });
    const result = await checks();
    expect(result.checks.find((c) => c.key === 'fake_open')).toMatchObject({
      blocking: true,
      count: 1,
      items: [{ kind: SOURCE_FAILED }],
    });
    expect(result.checks.some((c) => c.key === 'levels_unsigned')).toBe(true);
    expect(result.canPrepare).toBe(false);
    await expect(as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }))).rejects.toThrow();
  });

  it('counts for everyone, and names people only to those who hold the source’s permission', async () => {
    const found = async () => [{ personId: fx.persons.asha, date: '2026-10-14' }];
    const needing = async (namesNeed: string) => {
      remove = registerCloseItemSource({
        key: 'fake_open',
        messageKey: 'test.fake',
        namesNeed,
        items: found,
      });
      return (await checks()).checks.find((c) => c.key === 'fake_open');
    };
    expect(await needing('period.period.read')).toMatchObject({
      count: 1,
      items: [{ personId: fx.persons.asha }],
    });
    expect(await needing('test.nobody.read')).toMatchObject({ count: 1, items: [] });
  });

  it('clears when the source returns none, and the close can be prepared', async () => {
    source(async () => []);
    const result = await checks();
    expect(result.checks.find((c) => c.key === 'fake_open')).toMatchObject({ count: 0 });
    expect(result).toMatchObject({ blocking: 0, canPrepare: true });
    const request = await as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }));
    // Items that appear before the second person decides stop the approval too.
    source(async () => [{ personId: fx.persons.bala, date: '2026-10-15' }]);
    const [approval] = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, request.id));
    const admin = await t.actor('admin');
    await expect(
      as(admin, (s) => approveRequest(s, approval!.id, { comment: null }, { now: NOW })),
    ).rejects.toThrow();
  });
});
