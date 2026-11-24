import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb } from './client';
import { createWakingDatabase, isDatabaseReachable, type WakingDatabase } from './testing';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr';
const available = await isDatabaseReachable(baseUrl);
if (!available && process.env['TEST_REQUIRE_DB'] === 'true') {
  throw new Error('TEST_REQUIRE_DB=true but Postgres is unreachable');
}

/** The pool against a database that refuses connections first (a sleeping host's database waking). */
describe.skipIf(!available)('pool connect retry', () => {
  let waking: WakingDatabase | undefined;
  const lines: string[] = [];
  beforeAll(() => {
    vi.spyOn(console, 'info').mockImplementation((line: string) => void lines.push(String(line)));
  });
  afterEach(async () => {
    lines.length = 0;
    await waking?.close();
    waking = undefined;
  });

  it('a query whose connect is refused twice then works succeeds, and says so in plain lines', async () => {
    waking = await createWakingDatabase(baseUrl);
    const client = createDb(waking.url, {
      max: 2,
      connectRetryMillis: 10_000,
      connectRetryDelayMs: { first: 50, max: 100 },
      activityLabel: 'web',
    });
    try {
      // The port refuses until the database "wakes" after the first tries.
      setTimeout(() => void waking?.wake(), 200);
      const result = await client.db.execute<{ one: number }>(sql`select 1 as one`);
      expect(result.rows[0]?.one).toBe(1);
      const retries = lines.filter((l) => l === '[web] database not answering yet, trying again');
      expect(retries.length).toBeGreaterThanOrEqual(2);
    } finally {
      await client.close();
    }
  });

  it('a transaction (pool.connect) waits for the database in the same way', async () => {
    waking = await createWakingDatabase(baseUrl);
    const client = createDb(waking.url, {
      max: 2,
      connectRetryMillis: 10_000,
      connectRetryDelayMs: { first: 50, max: 100 },
    });
    try {
      setTimeout(() => void waking?.wake(), 200);
      const value = await client.db.transaction(async (tx) => {
        const r = await tx.execute<{ one: number }>(sql`select 1 as one`);
        return r.rows[0]?.one;
      });
      expect(value).toBe(1);
    } finally {
      await client.close();
    }
  });

  it('gives up with the connection error after the bounded time when it never answers', async () => {
    waking = await createWakingDatabase(baseUrl);
    const client = createDb(waking.url, {
      max: 1,
      connectRetryMillis: 600,
      connectRetryDelayMs: { first: 50, max: 100 },
    });
    const started = Date.now();
    try {
      await expect(client.pool.query('select 1')).rejects.toMatchObject({
        code: expect.stringMatching(/ECONNREFUSED/),
      });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(lines.length).toBeGreaterThan(2);
    } finally {
      await client.close();
    }
  });

  it('never repeats a statement: a statement error comes back once, with no retry line', async () => {
    waking = await createWakingDatabase(baseUrl);
    await waking.wake();
    const client = createDb(waking.url, {
      max: 1,
      connectRetryMillis: 10_000,
      connectRetryDelayMs: { first: 50, max: 100 },
    });
    try {
      await expect(client.pool.query('select no_such_column_xyz')).rejects.toMatchObject({
        code: '42703',
      });
      expect(lines).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it('without the option a refused connect fails at once (unchanged behaviour)', async () => {
    waking = await createWakingDatabase(baseUrl);
    const client = createDb(waking.url, { max: 1 });
    const started = Date.now();
    try {
      await expect(client.pool.query('select 1')).rejects.toBeDefined();
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await client.close();
    }
  });
});
