import type { PgBoss } from 'pg-boss';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '@solarhr/db';
import { AUTOMATION_SWEEP_QUEUE, registerAutomationJobs } from './automation-jobs';

/** The handlers as pg-boss would hold them. */
async function handlers(db: Database) {
  const held = new Map<string, () => Promise<unknown>>();
  const boss = {
    createQueue: async () => undefined,
    work: async (queue: string, handler: () => Promise<unknown>) => {
      held.set(queue, handler);
    },
    schedule: async () => undefined,
  } as unknown as PgBoss;
  await registerAutomationJobs(boss, { db, now: () => new Date(), schedules: null });
  return held;
}

/** A database whose first read waits for `release` and then fails. */
function failingDb() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chain: unknown = new Proxy(() => undefined, {
    get: (_target, property) =>
      property === 'then'
        ? (_ok: unknown, fail: (error: Error) => void) =>
            void gate.then(() => fail(new TypeError('no database')))
        : () => chain,
  });
  return { db: { select: () => chain } as unknown as Database, release: () => release() };
}

describe('the automation jobs', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs a skipped start and a failed run, and runs again afterwards', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { db, release } = failingDb();
    const sweep = (await handlers(db)).get(AUTOMATION_SWEEP_QUEUE)!;

    const first = sweep();
    expect(await sweep()).toEqual({ skipped: true });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('skipped'));
    release();
    expect(await first).toEqual({ failed: true });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('failed name=TypeError'));
    // The message of the error is not written.
    expect(error).not.toHaveBeenCalledWith(expect.stringContaining('no database'));
    expect(await sweep()).toEqual({ failed: true });
  });
});
