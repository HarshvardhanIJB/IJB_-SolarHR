import type { ReactNode } from 'react';
import { StaffShell } from '../../components/auth/staff-shell';
import { loadStaffProfile, requireSession } from '../../lib/server-session';

/** Everything under /staff that needs a signed-in staff user (and, if required, two-step verification). */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  const session = await requireSession('staff');
  const { role } = await loadStaffProfile();
  return (
    <StaffShell name={session.name} role={role}>
      {children}
    </StaffShell>
  );
}
