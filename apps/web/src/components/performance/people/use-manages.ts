'use client';

import { trpc } from '../../../trpc/client';

/**
 * Whether the signed-in person holds 1:1 notes over other people (a manager): only they are offered
 * to open a new 1:1. The server decides again on every call.
 */
export function useManagesOneOnOnes(): boolean {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return (me.data?.grants ?? []).some(
    (g) =>
      g.scopeType !== 'self' &&
      (g.permission === '*' ||
        g.permission === 'performance.*' ||
        g.permission === 'performance.oneonone.manage'),
  );
}
