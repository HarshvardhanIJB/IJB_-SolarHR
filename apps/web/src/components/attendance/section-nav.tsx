'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAccess } from './hooks';

/** Links between the attendance screens, filtered by what the signed-in user may open (one row, scrolls on phones). */
export function AttendanceSectionNav() {
  const t = useTranslations('attendance.nav');
  const pathname = usePathname();
  const access = useAccess();
  const items = [
    { id: 'me', href: '/staff/attendance', exact: true, show: access.record },
    { id: 'team', href: '/staff/attendance/team', exact: false, show: access.team },
    {
      id: 'requests',
      href: '/staff/attendance/regularisations',
      exact: false,
      show: access.regularisations,
    },
    { id: 'claims', href: '/staff/attendance/holiday-work', exact: false, show: access.claims },
    { id: 'shifts', href: '/staff/attendance/shifts', exact: false, show: access.rosterRead },
    { id: 'rosters', href: '/staff/attendance/rosters', exact: false, show: access.rosterRead },
    {
      id: 'settings',
      href: '/staff/attendance/settings',
      exact: false,
      show: access.policy || access.rosterRead,
    },
  ].filter((item) => item.show);
  return (
    <nav
      aria-label={t('section')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => {
        const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'inline-flex h-8 shrink-0 items-center rounded-control px-3 text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
              active ? 'bg-accent-soft text-accent-ink' : 'text-text-2 hover:bg-hover',
            )}
          >
            {t(item.id as 'me')}
          </Link>
        );
      })}
    </nav>
  );
}
