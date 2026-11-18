import pkg from '../../../package.json';
import { publicProcedure } from '../trpc';

export const health = publicProcedure.query(async ({ ctx }) => {
  let db: { ok: true; latencyMs: number } | { ok: false; latencyMs: null };
  try {
    db = { ok: true, ...(await ctx.pingDb()) };
  } catch {
    db = { ok: false, latencyMs: null };
  }
  return { ok: true as const, version: pkg.version, db };
});
