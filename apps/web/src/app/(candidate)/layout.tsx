import { getEnv } from '@solarhr/core';
import type { ReactNode } from 'react';
import { SignedInPortal } from '../../components/auth/portal-chrome';
import { OrgTodayProvider } from '../../components/org-today';
import { loadOrgName, loadOrgToday } from '../../lib/org-today';
import { requireSession } from '../../lib/server-session';

/** Everything under /candidate: the candidate portal, for signed-in candidates. */
export default async function CandidateLayout({ children }: { children: ReactNode }) {
  const session = await requireSession('candidate');
  const today = await loadOrgToday(session.orgId);
  const orgName = await loadOrgName(session.orgId);
  return (
    <SignedInPortal area="candidate" orgName={orgName} demo={getEnv().DEMO_MODE}>
      <OrgTodayProvider today={today}>{children}</OrgTodayProvider>
    </SignedInPortal>
  );
}
