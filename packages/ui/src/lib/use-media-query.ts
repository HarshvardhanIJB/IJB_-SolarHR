'use client';

import { useSyncExternalStore } from 'react';

/** Subscribe to a CSS media query. Server render returns `serverValue`. */
export function useMediaQuery(query: string, serverValue = false): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** True below the `md` breakpoint (phone layout). */
export function useIsPhone(): boolean {
  return useMediaQuery('(max-width: 767.98px)');
}
