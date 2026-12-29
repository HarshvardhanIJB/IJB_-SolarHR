'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { SectionTabs } from '../section-tabs';
import { useSettlementAccess } from './hooks';

/** Links between settlements, the bonus run and gratuity (one row, scrolls on phones). */
export function SettlementsSectionNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useTranslations('settlements.nav');
  const pathname = usePathname();
  const access = useSettlementAccess();
  const items = [
    { id: 'settlements', href: '/staff/payroll/settlements', show: access.read },
    { id: 'bonus', href: '/staff/payroll/bonus', show: access.bonusRead },
    { id: 'gratuity', href: '/staff/payroll/gratuity', show: access.gratuityRead },
  ].filter((i) => i.show);
  if (items.length < 2) return null;
  return (
    <SectionTabs
      label={t('label')}
      inHeader={inHeader}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: t(item.id as 'settlements'),
        active: pathname.startsWith(item.href),
      }))}
    />
  );
}
