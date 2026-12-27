'use client';

import { useRef, useState } from 'react';

/**
 * What a confirmation dialog is asking about. The dialog has no trigger of its own, so focus goes back
 * by hand to the button that opened it (keyboard users keep their place).
 */
export function useAsk<T>() {
  const [asked, setAsked] = useState<T | null>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  return {
    asked,
    ask: (value: T) => {
      returnTo.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setAsked(() => value);
    },
    onOpenChange: (open: boolean) => {
      if (open) return;
      setAsked(null);
      requestAnimationFrame(() => requestAnimationFrame(() => returnTo.current?.focus()));
    },
  };
}
