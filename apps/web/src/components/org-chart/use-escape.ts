'use client';

import { useEffect, useRef } from 'react';

/**
 * Esc closes a sheet. The design-system sheet did not react to Esc in this app, so the chart's
 * sheets close themselves. While a popup of its own is open (a list, a menu, a date picker, a
 * tooltip) Esc belongs to that popup first.
 */
export function useEscapeClose(open: boolean, onClose: () => void) {
  // Focus goes back to what had it (the seat card) when the sheet closes.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      opener.current = document.activeElement as HTMLElement | null;
      return;
    }
    const target = opener.current;
    opener.current = null;
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      if (target.isConnected && target !== document.body) target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const popup = document.querySelector(
        '[data-radix-popper-content-wrapper] :is([data-state="open"], [data-state="delayed-open"], [data-state="instant-open"])',
      );
      if (popup) return;
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);
}
