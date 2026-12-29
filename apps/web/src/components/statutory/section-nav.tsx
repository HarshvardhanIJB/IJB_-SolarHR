'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { SectionTabs } from '../section-tabs';
import { useStatutoryAccess } from './hooks';

/** Links between the sections of compliance: the calendar, the registers and the settings. */
export function ComplianceNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useTranslations('statutory.nav');
  const pathname = usePathname();
  const access = useStatutoryAccess();
  const items = [
    { id: 'calendar', href: '/staff/compliance', show: access.calendar },
    { id: 'registers', href: '/staff/compliance/registers', show: access.registers },
    { id: 'muster', href: '/staff/compliance/muster', show: access.muster },
    { id: 'settings', href: '/staff/compliance/settings', show: access.calendar },
  ].filter((i) => i.show);
  if (items.length < 2) return null;
  const other = items.filter((i) => i.id !== 'calendar').some((i) => pathname.startsWith(i.href));
  return (
    <SectionTabs
      label={t('label')}
      inHeader={inHeader}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: t(item.id as 'calendar'),
        active: item.id === 'calendar' ? !other : pathname.startsWith(item.href),
      }))}
    />
  );
}
