'use client';

import { useState } from 'react';
import { trpc } from '../trpc/client';

export type OnScreenMethod = 'typed' | 'drawn';
const ON_SCREEN: readonly OnScreenMethod[] = ['typed', 'drawn'];

/**
 * The ways of signing on screen this company counts, for every screen that takes a signature. A
 * method it does not count is not offered; the server refuses it in any case.
 */
export function useSignatureMethods() {
  const query = trpc.vault.signatureMethods.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const accepted = query.data ?? { typed: true, drawn: true };
  const [picked, setMethod] = useState<OnScreenMethod>('typed');
  const offered = ON_SCREEN.filter((method) => accepted[method]);
  const method = accepted[picked] ? picked : (offered[0] ?? picked);
  return { method, setMethod, offered };
}
