import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { auditLog, periodClosePeriods } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { materialisePeriods } from './index';
import { lockFor, periodsLock } from './locks';
import { createTeamFixture, seedPeriodCloseForTest, type TeamFixture } from './testing';

/*
 * Two requests that both find a period missing (a manager's home, the team page, the reminder job, a
 * payroll run) must both succeed and leave one row and one audit entry. The first transaction is held
 * open after it created the period, the second starts while it is open, and only then is the first
 * released, so the second really meets the first one's uncommitted row: the old select-then-insert
 * ended in a unique violation here. Fixed dates; no clock is read.
 */

const gate = await databaseTestGate();
const RANGE = (day: string) => ({ from: day, to: day });

describe.skipIf(!gate.available)('creating the same period at once (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  const as = <R>(work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, systemActor(t.orgId), work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'WPX' });
  }, 300_000);
  afterAll(() => t?.drop());

  const rowsFor = (from: string) =>
    t.client.db
      .select()
      .from(periodClosePeriods)
      .where(
        and(
          eq(periodClosePeriods.legalEntityId, fx.entityId),
          eq(periodClosePeriods.fromDate, from),
        ),
      );
  const auditsFor = async (id: string) =>
    (
      await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'period_close.period.generated')))
    ).length;
  /** Waits until another connection is blocked on a lock (the second request is waiting for the first). */
  const waitForBlocked = async () => {
    for (let i = 0; i < 400; i += 1) {
      const { rows } = await t.client.db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity
             where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if ((rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('The second request never waited for the first');
  };

  it('lets two concurrent requests both succeed with one row and one audit entry', async () => {
    const day = '2026-10-01'; // inside 26 September to 25 October
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let created!: () => void;
    const first = new Promise<void>((resolve) => {
      created = resolve;
    });
    // Request A creates the period and stays open (uncommitted) until released.
    const a = as(async (s) => {
      const rows = await materialisePeriods(s, { legalEntityId: fx.entityId, ...RANGE(day) });
      created();
      await held;
      return rows;
    });
    await first;
    // Request B starts while A's row is not yet visible to it.
    const b = as((s) => materialisePeriods(s, { legalEntityId: fx.entityId, ...RANGE(day) }));
    await waitForBlocked();
    release();
    const [rowsA, rowsB] = await Promise.all([a, b]);

    expect(rowsA).toHaveLength(1);
    expect(rowsB).toHaveLength(1);
    expect(rowsB[0]!.id).toBe(rowsA[0]!.id);
    const stored = await rowsFor('2026-09-26');
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ fromDate: '2026-09-26', toDate: '2026-10-25' });
    expect(await auditsFor(stored[0]!.id)).toBe(1);
  });

  it('survives many requests at once, and a repeat adds nothing', async () => {
    const day = '2026-11-02'; // inside 26 October to 25 November
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        as((s) => materialisePeriods(s, { legalEntityId: fx.entityId, ...RANGE(day) })),
      ),
    );
    const ids = new Set(results.map((r) => r[0]!.id));
    expect(ids.size).toBe(1);
    const stored = await rowsFor('2026-10-26');
    expect(stored).toHaveLength(1);
    expect(await auditsFor(stored[0]!.id)).toBe(1);
    await as((s) => materialisePeriods(s, { legalEntityId: fx.entityId, ...RANGE(day) }));
    expect(await auditsFor(stored[0]!.id)).toBe(1);
  });
  it('does not take the lock when every period already exists: a reader never waits for a writer', async () => {
    const day = '2026-10-01'; // created by the first test, so nothing is missing
    expect(await rowsFor('2026-09-26')).toHaveLength(1);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // Another transaction (a long payroll run, say) holds the entity's period lock.
    const holder = as(async (s) => {
      await lockFor(s, periodsLock(t.orgId, fx.entityId));
      locked();
      await held;
    });
    await lockTaken;
    const reader = as((s) => materialisePeriods(s, { legalEntityId: fx.entityId, ...RANGE(day) }));
    // The reader must come back while the lock is still held; if it queues behind it, that is a defect.
    let stop = false;
    const queued = (async () => {
      while (!stop) {
        const { rows } = await t.client.db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
               where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((rows[0]?.n ?? 0) > 0) return 'waited' as const;
        await new Promise((resolve) => setImmediate(resolve));
      }
      return 'stopped' as const;
    })();
    const outcome = await Promise.race([reader.then(() => 'returned' as const), queued]);
    stop = true;
    release();
    await holder;
    expect(outcome).toBe('returned');
    expect((await reader)[0]!.fromDate).toBe('2026-09-26');
  });
});
