'use client';

import { useCallback, useEffect, useState } from 'react';

/** Whole seconds left until a cooldown ends. `restart()` begins a new one. */
export function useCountdown(seconds: number, startActive = true) {
  const [endsAt, setEndsAt] = useState<number | null>(() =>
    startActive ? Date.now() + seconds * 1000 : null,
  );
  const [remaining, setRemaining] = useState(startActive ? seconds : 0);

  useEffect(() => {
    if (endsAt === null) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setRemaining(left);
      if (left === 0) setEndsAt(null);
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [endsAt]);

  const restart = useCallback(() => {
    setEndsAt(Date.now() + seconds * 1000);
    setRemaining(seconds);
  }, [seconds]);

  return { remaining, restart };
}
