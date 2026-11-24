import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { markDemoDatabase, resetEnvCache } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, createWakingDatabase, type TestDatabase } from '@solarhr/db/testing';
import { register } from './instrumentation';

const gate = await databaseTestGate();
const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr';
const keys = ['NODE_ENV', 'NEXT_RUNTIME', 'DEMO_MODE', 'DATABASE_URL'] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
const FAST = { first: 20, max: 50 };

function pointAt(databaseUrl: string): void {
  process.env['NEXT_RUNTIME'] = 'nodejs';
  process.env['DEMO_MODE'] = 'true';
  process.env['DATABASE_URL'] = databaseUrl;
  resetEnvCache();
}

/** Captures the lines and turns process.exit into a throw so a test can see it. */
function capture() {
  const out: string[] = [];
  vi.spyOn(console, 'info').mockImplementation((l: string) => void out.push(String(l)));
  vi.spyOn(console, 'error').mockImplementation((l: string) => void out.push(String(l)));
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  return { out, exit };
}

describe.skipIf(!gate.available)('web start-up waits for a waking database', () => {
  let marked: TestDatabase;
  let unmarked: TestDatabase;
  beforeAll(async () => {
    marked = await createTestDatabase(baseUrl);
    await markDemoDatabase(marked.client.db);
    unmarked = await createTestDatabase(baseUrl);
  }, 120_000);
  afterAll(async () => {
    await marked?.drop();
    await unmarked?.drop();
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else (process.env as Record<string, string>)[k] = saved[k]!;
    }
    resetEnvCache();
    vi.restoreAllMocks();
  });

  it('a connection refused twice, then answered: start-up goes on and says so in plain lines', async () => {
    const waking = await createWakingDatabase(marked.url);
    try {
      pointAt(waking.url);
      const { out, exit } = capture();
      setTimeout(() => void waking.wake(), 150);
      await expect(
        register({ databaseWaitMs: 10_000, retryDelayMs: FAST }),
      ).resolves.toBeUndefined();
      expect(exit).not.toHaveBeenCalled();
      expect(
        out.filter((l) => l === '[web] database not answering yet, trying again').length,
      ).toBeGreaterThanOrEqual(2);
      expect(out).toContain('[web] demo mode: database is marked as a demo database');
    } finally {
      await waking.close();
    }
  });

  it('a database that never answers: one plain line, exit 1, within the bounded time', async () => {
    const waking = await createWakingDatabase(marked.url);
    try {
      pointAt(waking.url);
      const { out, exit } = capture();
      const started = Date.now();
      await expect(register({ databaseWaitMs: 700, retryDelayMs: FAST })).rejects.toThrow('exit 1');
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(exit).toHaveBeenCalledWith(1);
      const last = out[out.length - 1] ?? '';
      expect(last).toContain('[web] stopping: the database did not answer for 1 seconds');
      expect(last).not.toMatch(/ECONNREFUSED|postgres:\/\//);
    } finally {
      await waking.close();
    }
  });

  it('a database that answers but has no marker stops at once, with no retry', async () => {
    pointAt(unmarked.url);
    const { out, exit } = capture();
    const started = Date.now();
    await expect(register({ databaseWaitMs: 10_000, retryDelayMs: FAST })).rejects.toThrow(
      'exit 1',
    );
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(exit).toHaveBeenCalledWith(1);
    expect(out.some((l) => l.includes('trying again'))).toBe(false);
    expect(out[out.length - 1]).toContain('not marked as a demo database');
  });

  it('a rejected password is not a waking database: stops at once, no retry', async () => {
    const url = new URL(marked.url);
    url.password = 'wrong-password-for-test';
    pointAt(url.toString());
    const { out, exit } = capture();
    const started = Date.now();
    await expect(register({ databaseWaitMs: 10_000, retryDelayMs: FAST })).rejects.toThrow(
      'exit 1',
    );
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(exit).toHaveBeenCalledWith(1);
    expect(out.some((l) => l.includes('trying again'))).toBe(false);
    expect(out[out.length - 1]).toContain('[web] stopping: start-up failed');
  });
});
