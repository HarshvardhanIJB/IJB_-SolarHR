import { getEnv } from '@solarhr/core';
import type { ReactNode } from 'react';
import { StaffShell } from '../../components/auth/staff-shell';
import { OrgTodayProvider } from '../../components/org-today';
import { loadOrgToday } from '../../lib/org-today';
import { loadStaffProfile, requireSession } from '../../lib/server-session';

/** Everything under /staff that needs a signed-in staff user (and, if required, two-step verification). */
export default async function StaffLayout({ children }: { children: ReactNode }) {
  const session = await requireSession('staff');
  const { role, nav } = await loadStaffProfile();
  const today = await loadOrgToday(session.orgId);
  return (
    <StaffShell
      name={session.name}
      role={role}
      demo={getEnv().DEMO_MODE}
      access={
        nav ?? {
          entries: ['home', 'approvals', 'security'],
          approvals: 0,
          hiringLinks: [],
          paletteLinks: [],
        }
      }
    >
      <OrgTodayProvider today={today}>{children}</OrgTodayProvider>
    </StaffShell>
  );
}
