import type { ReactNode } from 'react';
import { SignedInPortal } from '../../components/auth/portal-chrome';
import { requireSession } from '../../lib/server-session';

/** Signed-in staff who still need to enrol two-step verification: light chrome, no app navigation. */
export default async function SetupLayout({ children }: { children: ReactNode }) {
  await requireSession('staff');
  return <SignedInPortal area="staff">{children}</SignedInPortal>;
}
