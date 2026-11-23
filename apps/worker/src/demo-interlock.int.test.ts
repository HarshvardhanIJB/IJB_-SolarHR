import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getEnv } from '@solarhr/core';
import { createDb } from '@solarhr/db';
import { demoDatabaseMarker } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { sql } from '@solarhr/db/orm';
import { waitForDemoMarker } from './demo-wait';
import { startRuntime } from './runtime';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('worker start-up with demo mode (database)', () => {
  let t: SeededTestDatabase;
  const renderer = {
    fontCss: '',
    async render() {
      return Buffer.from('x');
    },
    async close() {},
  };
  const options = () => ({
    env: { ...getEnv(), DATABASE_URL: t.url, DEMO_MODE: true, QUIET_WHEN_IDLE: false },
    quiet: false,
    renderer,
  });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 120_000);
  afterAll(() => t?.drop());

  it('refuses to start with DEMO_MODE=true when the database is not marked as a demo', async () => {
    await expect(startRuntime(options())).rejects.toThrow(/not marked as a demo database/);
  });

  it('starts once the database is marked, and always starts with demo mode off', async () => {
    const off = await startRuntime({ ...options(), env: { ...options().env, DEMO_MODE: false } });
    await off.stop();
    const db = createDb(t.url, { max: 1 });
    await db.db.insert(demoDatabaseMarker).values({ orgId: t.orgId });
    await db.close();
    const on = await startRuntime(options());
    await on.stop();
  });
});

describe.skipIf(!gate.available)('worker waits for the release step (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 120_000);
  afterAll(() => t?.drop());

  it('starts nothing while the marker is missing, goes on once the release step writes it', async () => {
    const log: string[] = [];
    const waiting = waitForDemoMarker(t.url, {
      intervalMs: 100,
      limitMs: 20_000,
      log: (line) => log.push(line),
    });
    let done = false;
    void waiting.then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(done).toBe(false);
    expect(log).toEqual(['[worker] waiting for the release step to prepare the demo database']);
    // No queue has been created: pg-boss has not started.
    const probe = createDb(t.url, { max: 1 });
    const queues = await probe.db.execute<{ found: boolean }>(
      sql`select to_regclass('pgboss.job') is not null as found`,
    );
    expect(queues.rows[0]?.found).toBe(false);
    await probe.db.insert(demoDatabaseMarker).values({ orgId: t.orgId });
    await probe.close();
    await waiting;
    expect(done).toBe(true);
    // And it does not say anything again.
    expect(log).toHaveLength(1);
  });

  it('a marked database starts at once, and an unmarked one gives up with the usual error', async () => {
    const started = Date.now();
    await waitForDemoMarker(t.url, { intervalMs: 5_000, limitMs: 20_000 });
    expect(Date.now() - started).toBeLessThan(3_000);
    const other = await createSeededTestDatabase();
    try {
      await expect(
        waitForDemoMarker(other.url, { intervalMs: 50, limitMs: 300, log: () => undefined }),
      ).rejects.toThrow(/not marked as a demo database/);
    } finally {
      await other.drop();
    }
  });
});
