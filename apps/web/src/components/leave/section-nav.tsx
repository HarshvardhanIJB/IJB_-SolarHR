'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { SectionTabs } from '../section-tabs';
import { useAccess } from './hooks';

/** Links between the leave screens, filtered by what the signed-in user may open (one row, scrolls on phones). */
export function LeaveSectionNav({ inHeader = false }: { inHeader?: boolean }) {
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
    <SectionTabs
      label={t('section')}
      inHeader={inHeader}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: t(item.id as 'me'),
        active: item.exact ? pathname === item.href : pathname.startsWith(item.href),
      }))}
    />
  );
}
