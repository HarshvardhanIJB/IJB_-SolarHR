'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { SectionTabs } from './section-tabs';

const items = [
  { id: 'positions', href: '/staff/organisation', exact: false },
  { id: 'chart', href: '/staff/organisation/chart', exact: false },
  { id: 'headcount', href: '/staff/organisation/headcount', exact: false },
  { id: 'departments', href: '/staff/organisation/departments', exact: true },
  { id: 'changes', href: '/staff/organisation/changes', exact: true },
  { id: 'import', href: '/staff/organisation/import', exact: false },
  { id: 'grades', href: '/staff/settings/grades', exact: true },
  { id: 'designations', href: '/staff/settings/designations', exact: true },
  { id: 'costCentres', href: '/staff/settings/cost-centres', exact: true },
] as const;

/**
 * Links between the organisation screens, one tab row. `inHeader` when it sits in the page header's
 * `tabs` slot.
 */
export function OrgSectionNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useTranslations('org.nav');
  const pathname = usePathname();
  const active = (item: (typeof items)[number]) => {
    if (item.id === 'positions') {
      return pathname === item.href || pathname.startsWith('/staff/organisation/positions');
    }
    return item.exact ? pathname === item.href : pathname.startsWith(item.href);
  };
  return (
    <SectionTabs
      label={t('section')}
      inHeader={inHeader}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: t(item.id),
        active: active(item),
      }))}
    />
  );
}
