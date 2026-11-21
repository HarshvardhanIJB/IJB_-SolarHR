'use client';

import { trpc } from '../../trpc/client';

/**
 * Today as the organisation sees it (YYYY-MM-DD in its own time zone), from the server. Null until
 * it arrives: screens wait for it instead of using the browser's clock, which may be in another
 * zone (or, in tests, somewhere else entirely).
 */
export function useOrgToday(): string | null {
  const query = trpc.interviews.today.useQuery(undefined, { staleTime: 60_000, retry: false });
  return query.data?.today ?? null;
}
