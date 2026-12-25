'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAccess } from './hooks';

/** Links between the leave screens, filtered by what the signed-in user may open (one row, scrolls on phones). */
export function LeaveSectionNav() {
  const t = useTranslations('leave.nav');
  const pathname = usePathname();
  const access = useAccess();
  const items = [
    { id: 'me', href: '/staff/leave', exact: true, show: access.balances || access.apply },
    { id: 'team', href: '/staff/leave/team', exact: false, show: access.requests },
    { id: 'requests', href: '/staff/leave/requests', exact: false, show: access.team },
    { id: 'holidays', href: '/staff/leave/holidays', exact: false, show: access.holidays },
    {
      id: 'types',
      href: '/staff/leave/types',
      exact: false,
      show: access.types && (access.typeManage || access.team),
    },
    {
      id: 'balances',
      href: '/staff/leave/balances',
      exact: false,
      show: access.balancesWide || access.adjustments,
    },
    { id: 'lop', href: '/staff/leave/loss-of-pay', exact: false, show: access.lop },
    { id: 'yearEnd', href: '/staff/leave/year-end', exact: false, show: access.yearEnd },
    { id: 'settings', href: '/staff/leave/settings', exact: false, show: access.settings },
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
