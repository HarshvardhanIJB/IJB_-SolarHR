import { initTRPC } from '@trpc/server';

export interface Context {
  /** Resolves with the database round-trip time, or rejects when the database is unreachable. */
  pingDb: () => Promise<{ latencyMs: number }>;
}

const t = initTRPC.context<Context>().create();

export const router = t.router;
export const publicProcedure = t.procedure;
export const createCallerFactory = t.createCallerFactory;
