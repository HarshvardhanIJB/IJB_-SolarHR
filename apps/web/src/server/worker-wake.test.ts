import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appRouter } from './routers/_app';
import { createCallerFactory, type Context, type ProcedureMeta } from './trpc';
import { signalWorker } from './worker-signal';
import type * as WorkerSignalModule from './worker-signal';

vi.mock('./worker-signal', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkerSignalModule>()),
  signalWorker: vi.fn(),
}));

/*
 * What wakes a quiet worker. The wake-up happens once the session is known and before anything is
 * read, so no database is needed: each call here ends where it would first reach for one.
 */

const ID = '00000000-0000-4000-8000-000000000001';

const context: Context = {
  pingDb: async () => ({ latencyMs: 0 }),
  getDb: () => {
    throw new Error('no database here');
  },
  getSessionUser: async () => ({
    userId: ID,
    orgId: ID,
    userType: 'staff',
    twoFactorEnabled: true,
  }),
  request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
};
const caller = createCallerFactory(appRouter)(context);

describe('waking the worker', () => {
  beforeEach(() => {
    vi.mocked(signalWorker).mockClear();
  });

  it('may be declared unneeded by the search alone: it is the one POST that writes nothing', () => {
    const declared = Object.entries(
      appRouter._def.procedures as unknown as Record<string, { _def: { meta?: ProcedureMeta } }>,
    )
      .filter(([, procedure]) => procedure._def.meta?.writesNothing)
      .map(([path]) => path);
    expect(declared).toEqual(['search.query']);
  });

  it('is not done by a search, although it goes by POST', async () => {
    await expect(caller.search.query({ q: 'anything' })).rejects.toThrow('no database here');
    expect(signalWorker).not.toHaveBeenCalled();
  });

  it('is still done by a mutation, as queued work, and by a query, as activity', async () => {
    await expect(caller.approvals.request.approve({ id: ID })).rejects.toThrow('no database here');
    expect(signalWorker).toHaveBeenCalledWith('queued');
    vi.mocked(signalWorker).mockClear();
    await expect(caller.approvals.inbox.counts()).rejects.toThrow('no database here');
    expect(signalWorker).toHaveBeenCalledExactlyOnceWith('activity');
  });
});
