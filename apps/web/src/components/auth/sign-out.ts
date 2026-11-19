'use client';

import { useCallback, useState } from 'react';
import { authClient } from '../../lib/auth-client';
import { goTo } from '../../lib/navigation';
import { SIGN_IN, type Area } from '../../lib/route-access';

/** Ends the session on the server, then returns to that area's sign-in screen. */
export function useSignOut(area: Area) {
  const [pending, setPending] = useState(false);
  const signOut = useCallback(async () => {
    setPending(true);
    try {
      await authClient.signOut();
    } finally {
      goTo(SIGN_IN[area]);
      setPending(false);
    }
  }, [area]);
  return { signOut, pending };
}
