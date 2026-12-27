'use client';

import { useEffect, type RefObject } from 'react';

/**
 * Focuses a screen's first field where there is a mouse or trackpad. On a touch screen focusing it
 * would open the keyboard over the title before the person has read it.
 */
export function useFinePointerFocus(ref: RefObject<HTMLElement | null>, step?: string) {
  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) ref.current?.focus();
  }, [ref, step]);
}
