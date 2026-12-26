'use client';

import { toast } from '@solarhr/ui';
import { useEffect, useRef } from 'react';

/**
 * For an action whose refusal is shown inline. The call can outlive the screen that shows it (a dialog
 * closed with Escape, another tab chosen): then the refusal is said in a toast, so it is never lost.
 * `onError` goes in the options of `useMutation`, which still run after the component has gone.
 */
export function useLostRefusal(errorText: (error: unknown) => string) {
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return {
    gone: () => !shown.current,
    onError: (error: unknown) => {
      if (!shown.current) toast({ title: errorText(error), tone: 'negative' });
    },
  };
}
