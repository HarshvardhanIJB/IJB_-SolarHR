'use client';

import { useEffect } from 'react';

/**
 * Sets `data-hydrated` on <html> once React has taken over the page. Browser tests wait for it
 * before typing, because a form filled before hydration loses what was typed. Harmless otherwise.
 */
export function HydrationMarker() {
  useEffect(() => {
    document.documentElement.dataset.hydrated = 'true';
  }, []);
  return null;
}
