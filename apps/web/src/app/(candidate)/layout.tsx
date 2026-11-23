import { getEnv } from '@solarhr/core';
import type { ReactNode } from 'react';
import { SignedInPortal } from '../../components/auth/portal-chrome';
import { requireSession } from '../../lib/server-session';

/** Everything under /candidate: the candidate portal, for signed-in candidates. */
export default async function CandidateLayout({ children }: { children: ReactNode }) {
  await requireSession('candidate');
  return (
    <SignedInPortal area="candidate" demo={getEnv().DEMO_MODE}>
      {children}
    </SignedInPortal>
  );
}
