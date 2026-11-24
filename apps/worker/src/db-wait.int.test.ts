import { afterEach, describe, expect, it, vi } from 'vitest';
import { databaseTestGate } from '@solarhr/core/testing';
import { createWakingDatabase } from '@solarhr/db/testing';
import { waitForDatabase } from './db-wait';

const gate = await databaseTestGate();
const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr';

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!gate.available)('worker waits for a waking database', () => {
  it('a connection refused twice, then answered, is not fatal', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'info').mockImplementation((l: string) => void lines.push(String(l)));
    const waking = await createWakingDatabase(baseUrl);
    try {
      setTimeout(() => void waking.wake(), 150);
      await waitForDatabase(waking.url, {
        totalMs: 10_000,
        retryDelayMs: { first: 20, max: 50 },
      });
      expect(
        lines.filter((l) => l === '[worker] database not answering yet, trying again').length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      await waking.close();
    }
  });

  it('a database that never answers throws a connection error within the bounded time', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const waking = await createWakingDatabase(baseUrl);
    try {
      const started = Date.now();
      await expect(
        waitForDatabase(waking.url, { totalMs: 500, retryDelayMs: { first: 20, max: 50 } }),
      ).rejects.toMatchObject({ code: 'ECONNREFUSED' });
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await waking.close();
    }
  });
});
