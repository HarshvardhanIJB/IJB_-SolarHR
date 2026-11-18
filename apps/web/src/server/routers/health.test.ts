import { describe, expect, it } from 'vitest';
import { createCallerFactory } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);

describe('health', () => {
  it('reports the version and a healthy database', async () => {
    const caller = createCaller({ pingDb: async () => ({ latencyMs: 2 }) });
    const result = await caller.health();
    expect(result.ok).toBe(true);
    expect(result.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(result.db).toEqual({ ok: true, latencyMs: 2 });
  });

  it('reports a database failure without throwing', async () => {
    const caller = createCaller({
      pingDb: async () => {
        throw new Error('connection refused');
      },
    });
    expect((await caller.health()).db).toEqual({ ok: false, latencyMs: null });
  });
});
