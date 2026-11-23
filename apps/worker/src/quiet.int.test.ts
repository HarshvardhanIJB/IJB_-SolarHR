import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { and, eq, sql } from '@solarhr/db/orm';
import { notifications } from '@solarhr/db';
import { getEnv } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createClaimsTable, createClaimWorkflow, runner } from '@solarhr/core/testing/approvals';
import { createActivityGate } from './quiet';
import { startRuntime } from './runtime';

const gate = await databaseTestGate();
const HOUR = 3_600_000;
const APP_NAME = 'solarhr-quiet-test';

/**
 * The quiet switch against the real worker runtime (pg-boss, queues, sweeps) on a throwaway
 * database: when it goes quiet it holds no database connection at all, and what fell due while it
 * slept is done once it wakes. Connections are counted from outside, in pg_stat_activity, by the
 * application name the runtime's connections carry (pg-boss names its own).
 */
describe.skipIf(!gate.available)('worker quiet when idle (database)', () => {
  let t: SeededTestDatabase;
  let observer: pg.Client;
  const fakeRenderer = {
    fontCss: '',
    async render() {
      return Buffer.from('%PDF-fake');
    },
    async close() {},
  };

  const connections = async () => {
    const { rows } = await observer.query<{ n: string }>(
      `select count(*)::text as n from pg_stat_activity
        where datname = $1 and (application_name = $2 or application_name like 'pgboss:%')`,
      [t.name, APP_NAME],
    );
    return Number(rows[0]?.n ?? 0);
  };
  const waitFor = async <T>(probe: () => Promise<T | undefined>, timeoutMs = 30_000) => {
    const started = Date.now();
    for (;;) {
      const value = await probe();
      if (value !== undefined) return value;
      if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  const runtimeOptions = () => ({
    env: { ...getEnv(), DATABASE_URL: t.url, QUIET_WHEN_IDLE: true, DEMO_MODE: false },
    quiet: true,
    renderer: fakeRenderer,
  });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await createClaimsTable(t.client.db);
    await createClaimWorkflow(t);
    const base = new URL(t.url);
    base.pathname = '/postgres';
    observer = new pg.Client({ connectionString: base.toString() });
    await observer.connect();
    // Connections made after this line (pg-boss's and the runtime's own pool) carry this name.
    process.env.PGAPPNAME = APP_NAME;
  });
  afterAll(async () => {
    delete process.env.PGAPPNAME;
    await observer?.end();
    await t?.drop();
  });

  it('holds no database connection once it has gone quiet, and holds none while asleep', async () => {
    const handle = await startRuntime(runtimeOptions());
    expect(await connections()).toBeGreaterThan(0);
    await handle.stop();
    const left = await waitFor(async () => ((await connections()) === 0 ? 0 : undefined), 5_000);
    expect(left).toBe(0);
    // Nothing reconnects by itself: no polling, no timers.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(await connections()).toBe(0);
  });

  it('does what fell due while it slept as soon as it wakes (nothing is lost by sleeping)', async () => {
    const r = runner(t);
    const inApp = async (requestId: string) =>
      (
        await t.client.db
          .select({ userId: notifications.userId })
          .from(notifications)
          .where(
            and(
              eq(notifications.eventKey, 'approvals.request.reminder'),
              sql`${notifications.link}->>'entityId' = ${requestId}`,
            ),
          )
      ).map((row) => row.userId);

    const gateUnderTest = createActivityGate({
      idleMs: 2_000,
      log: () => undefined,
      start: () => startRuntime(runtimeOptions()),
    });
    // Awake, then idle until it has gone quiet.
    await gateUnderTest.touch('test');
    await waitFor(async () => (gateUnderTest.state() === 'stopped' ? true : undefined), 15_000);
    expect(await connections()).toBe(0);

    // While it sleeps, a claim goes 30 hours without a decision: its 24-hour reminder fell due.
    const { request } = await r.submitClaim(
      'employee',
      { amountPaise: 100n },
      { now: new Date(Date.now() - 30 * HOUR) },
    );
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(await inApp(request.id)).toEqual([]);

    // Someone arrives: it wakes, catches up, and the reminder goes out.
    await gateUnderTest.touch('wake call');
    const sentTo = await waitFor(async () => {
      const users = await inApp(request.id);
      return users.length ? users : undefined;
    });
    expect(sentTo).toEqual([t.userId('manager')]);
    await gateUnderTest.shutdown();
    expect(await connections()).toBe(0);
  });
});
